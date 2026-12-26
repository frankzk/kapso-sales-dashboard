// MOM v1 — macroetapas calculadas del Master de Pedidos.
//
// Es la navegación operativa principal del Master de Pedidos. Los estados
// `general_status` / `operational_status` se conservan como compatibilidad y
// evidencia histórica, pero las colas del equipo se organizan con el MOM.

// Cambia cuando una nueva fase altera la precedencia o los motivos de cierre.
// El cron usa esta versión para recalcular gradualmente todo el histórico sin
// necesitar un script con credenciales locales.
import { gfBoxClosed } from "@/lib/gf-courier-status";
import { isNonMetroLimaLocation } from "@/lib/order-coverage";
import { legacySaleCancelledAt } from "@/lib/legacy-sale-cancel";
import { isReplacedOwnOutput, replacedOutputIds } from "@/lib/gf-replaced-output";
import {
  CONFIRMATION_CONTACT_KINDS,
  CONFIRMATION_FOLLOWUP_KINDS,
  CONFIRMATION_LAST_ATTEMPT_KINDS,
  hasConfirmationSignal,
  limaDayKey,
  reachedLastAttempt,
} from "@/lib/order-confirmation";
import {
  RECOVERY_LABEL,
  expiredRecoveryKind,
  recoveryActive,
  recoveryWindow,
} from "@/lib/reproprovincia";
import {
  swaypDesdeConfirmacionCase,
  swaypDesdeConfirmacionFailed,
  swaypNoEntregoMotivo,
} from "@/lib/swayp-desde-confirmacion";

// v1.41 (17-11-2026, owner: «esto está super mal»): la guía que el courier
// anuló ANTES de que la caja saliera abre la recuperación, en Lima y en
// provincia, como la anulada después de salir (lib/reproprovincia.ts,
// `guideAnnulledBeforeDispatch`). #KP206984: GF Courier la anuló porque la
// clienta «quiere para otro día» y el pedido quedó «Anulado y cerrado». Solo
// mientras su ventana está abierta: medido el 17-11-2026, 6 de Lima y 8 de
// provincia vuelven a Por reprogramar Lima / Gestión Reproprovincia; lo de más
// de 30 días sigue cerrado. Cambia filas que nadie tocó, así que la versión sube.
//
// v1.40 (08-11-2026, owner): la provincia de un pedido de WooCommerce sale del
// ubigeo que la clienta eligió en el formulario de la web (`_cod_territorio`,
// lib/woo-territorio.ts, MOM §38.6), después de la corrección manual y antes
// que la guía, lo aprendido por distrito y el resto. Medido el 08-11-2026: 214
// pedidos de la web (116 abiertos) con otra provincia en el Master. SOLO cambia
// pedidos de WooCommerce, así que la subida es ACOTADA (`NARROW_VERSION_BUMP`,
// lib/order-master.ts): el cron recalcula los ~4.000 pedidos `wc-…`, no los
// ~33.500 de Shopify, cuya fila en `mom-v1.39` sigue siendo la vigente.
//
// v1.39 (05-11-2026, owner, #KP200684): el rechazo en la puerta de Aliclik con
// el paquete de vuelta (`REFUSED · TO_RETURN` o `REFUSED · STORE_CENTRAL`) abre
// la recuperación sin esperar a que Aliclik anule la guía
// (`aliclikRefusedReturning`, lib/reproprovincia.ts, MOM §11). En Lima pasa de
// «En tránsito» a «Por reprogramar Lima» y Grupo GF lo puede tomar. Al
// 05-11-2026 eran 3 pedidos de Lima y 9 de Provincia; la versión sube para que
// el cron los recalcule.
//
// v1.38 (03-11-2026): el recálculo por lotes ya lee todos los hechos
// (`readAllPages`, MOM §7.1). La versión sube para que el cron recalcule todo
// con los hechos completos: quedaban pedidos con un «Entregado» a mano sin
// aplicar (#AUR173616, #KP124830, #KP126160) que no se habían vuelto a recalcular.
//
// v1.37 (03-11-2026, owner): la ventana de recuperación de 7 días de Kenku y
// Aurela es de Provincia. Lima tiene la suya, 21 días
// (`LIMA_RECOVERY_DAYS`, `recoveryWindowDaysForOperation`, lib/reproprovincia.ts,
// MOM §11). Un intento fallido de Lima de hace 8–21 días vuelve de anulado o
// devuelto a «En curso · Por reprogramar Lima»; la versión sube para que el cron
// los recalcule.
//
// v1.36 (02-11-2026, owner, #KP142611): un distrito de Lima Metropolitana que
// se repite en provincia (La Victoria también es Chiclayo) ya no toma provincia
// Lima/Callao de lo aprendido, de una guía, del carrito ni del historial cuando
// el pin está claramente fuera de Lima, cuando el ubigeo de la primera guía de
// Aliclik es de otro departamento o cuando el «departamento» del pedido no es
// uno («Chiclayo», una provincia, se lee como Lambayeque)
// (`limaProvinceTrusted`, lib/district-learning.ts, MOM §19.0). Cambia la
// provincia de esos pedidos; la versión sube para que el cron los recalcule.
//
// v1.35 (01-11-2026): dos reglas del owner. (1) El envío pagado en la agencia
// vale también con un solo Yape (lib/agency-shipping.ts; #KP138744, #KP129106).
// (2) La devolución queda probada si el courier recogió el paquete
// (`custody_transferred_at`), aunque la guía no traiga despacho
// (lib/order-status.ts, `leftWithCourier`; #KP117015 y ~50 más seguían «En
// curso · En tránsito»). La versión sube para que el cron los reconcilie.
//
// v1.34 (01-11-2026): en Agencia, con el paquete recogido, hasta S/ 15 que
// faltan son el envío que la clienta pagó en el mostrador y el pedido está
// pagado completo (lib/agency-shipping.ts, decisión del owner, MOM §6.5). Eran
// 21 pedidos en «Recogido sin pago completo» por S/ 8 o S/ 10. La versión sube
// para que el cron los reconcilie.
//
// v1.33 (01-11-2026): faltar menos de S/ 1 es redondeo y está pagado
// (lib/payment-rounding.ts, decisión del owner, MOM §6.5). El descuento deja
// céntimos (S/ 134,10) y la clienta yapea redondo (S/ 30 + S/ 104): 10 pedidos
// quedaban en «Recogido sin pago completo», sin boleta, por S/ 1,20 entre
// todos. La versión sube para que el cron los reconcilie.
//
// v1.32 (25-10-2026): la provincia de un pedido de Lima Metropolitana o el
// Callao ya no sale de lo aprendido por nombre de distrito cuando contradice su
// departamento, ni de una guía que la copió (lib/district-learning.ts, MOM
// §19.0). «miraflores → arequipa», aprendido de un pedido de Arequipa, dejó los
// de Miraflores de Lima con provincia «arequipa»; medidos ~700 pedidos de Lima
// con una provincia imposible («arequipa», «HUARAZ», «lince», «san roman»…). No
// cambia coberturas: con el departamento del pedido conocido, la provincia no
// entra a `order_coverage_for`. La versión sube para que el cron los recalcule.
//
// v1.31 (21-10-2026): el costo logístico de Grupo GF («propio») sale de su
// Tarifario (`logistics_district_tariffs`, lib/gf-tariff.ts, MOM §14, §29.8;
// decisión del dueño del 19-10-2026), no de Costos › Costos logísticos: la
// tarifa del distrito que regía el día del costo (el último movimiento, como
// con cualquier courier), la del contrato de la tienda si la hay, por el primer
// intento y por cada intento adicional de sus propias salidas; sin devolución
// aparte. Sin tarifa, o con un día anterior a su vigencia, queda vacío. No
// cambia etapas. La versión sube para que el cron recalcule `logistics_cost`.
//
// v1.30 (15-10-2026): «Salió con» (`dispatched_with`, 0266, MOM §9.3): con quién
// salió cada pedido, motorizado de Grupo GF incluido. Y los intentos de Grupo
// GF cuentan también las paradas del cuaderno histórico (`delivery_stops` sin
// evento). No cambia etapas ni costos. La versión sube para que el cron
// recalcule.
//
// v1.29 (15-10-2026): la columna de intentos suma las visitas que se deducen
// de los estados de Swayp y de Tanders (`courierVisitAttempts`, MOM §9.3): los
// 11 «Por reprogramar Lima» del 11 y 12/10 decían «0 intentos» con la
// Devolución de Swayp o el Returned de Tanders a la vista. No cambia etapas ni
// costos. La versión sube para que el cron recalcule.
//
// v1.28 (15-10-2026): la columna de intentos suma también los que reporta Urpi
// en su export (`urpiAttempts`, MOM §9.3, §30.11): #KP131545, cancelado por
// Urpi el 01/09, decía «0 intentos». No cambia etapas ni costos. La versión sube
// para que el cron recalcule; desde la 0265 el barrido además detecta los
// pedidos con filas de Urpi nuevas o cambiadas.
//
// v1.27 (15-10-2026): el número de intentos (`attempt_count`) cuenta también las
// paradas que reportan nuestros motorizados (`ownRiderAttempts`, MOM §14). No
// cambia ninguna etapa ni el costo, pero sí la columna de 487 pedidos con un «No
// entregado» de Grupo GF que decían «0 intentos», y la de los entregados por
// Grupo GF (de 0 a 1). La versión sube para que el cron recalcule.
//
// v1.26 (12-10-2026): «Sacar con salida nueva» (MOM §9.3, §29.13, decisión del
// owner). Un pedido puede tener una salida de Grupo GF REEMPLAZADA que el
// motorizado todavía tiene (custodia `retorno` y evento `output_replaced`,
// `isReplacedOwnOutput`) y otra saliendo. La que vuelve no es la vigente ni
// reabre «Por reprogramar Lima»: el pedido sigue a la salida nueva (Por armar →
// Por despachar → En curso). Al recibirla, su «Rechazó el pedido» tampoco lo
// devuelve a reprogramar, y si el pedido ya se entregó espera a que se registre
// el reingreso a stock (`devolucion_pendiente_inventario`). Una parada del
// cuaderno (sin salida) anterior a una salida, o cualquiera para la caja
// reemplazada, ya no se le atribuye. Una salida en `retorno` sin el evento
// («Solicitar devolución») resuelve como antes. La versión sube para que el cron
// recalcule.
//
// v1.25 (10-10-2026): un pedido pagado completo directo a la tienda, sin courier
// que cobre, no espera liquidación (MOM §6.5, decisión del owner). Entregado fuera
// de Agencia, sin ninguna salida ni parada de motorizado y con `pago_completo` sin
// reembolso, va a «Finalizado · Entregado y cerrado» en vez de quedarse para
// siempre en «Por cerrar · Pendiente de liquidación»: nadie tiene dinero que
// rendir y ningún `liquidation_closed` iba a llegar. Medido el 09-10-2026: 28
// pedidos y S/ 4.838,70 (Kenku 22 / S/ 3.997,50; Aurela 6 / S/ 841,20), todos
// provincia COD marcados «entregado» a mano. Cambia filas que nadie tocó, así
// que sube.
//
// v1.24 (09-10-2026): Swayp desde Por confirmar (MOM §11.11). Un pedido que salió
// por Swayp con el botón de la mesa de confirmación y Swayp NO entregó vuelve a
// «Por confirmar · Swayp no entregó» en vez de ir a Gestión Reproprovincia, para
// que entre otra vez a las llamadas. Solo mueve pedidos con el hecho nuevo
// `swayp_desde_por_confirmar`, pero la versión sube para que el cron recalcule.
//
// v1.23 (30-09-2026): en Lima, lo que cualquier courier no entrega pasa a «Por
// reprogramar Lima»; solo la entrega lleva a cerrar y solo la anulación en
// Shopify termina la venta (owner). Dos cambios: una guía ANULADA DESPUÉS DE
// SALIR abre la recuperación con cualquier courier (lib/reproprovincia.ts,
// `guideAnnulledAfterDispatch`: #AUR177276, Tanders `CANCELLED` con la caja ya
// devuelta, estaba en Por cerrar), y «Rechazó el pedido» del motorizado propio
// deja de cerrar la venta: se reprograma como cualquier «No entregado»
// (deshace la v1.15/v1.16/v1.17 para el rechazo). Cambia filas que nadie tocó,
// así que la versión sube.
//
// v1.22 (29-09-2026): Swayp que no entrega abre la recuperación, igual que
// Tanders (lib/reproprovincia.ts, `swaypGuideFailed`): su Devolución (8) y su
// Devolución confirmada (9, 12) mandan el pedido a «Por reprogramar Lima» —y a
// la lista de Grupo GF— o a Gestión Reproprovincia, con la ventana de la tienda
// anclada en la salida. Hasta hoy el estado de Swayp nunca pasaba de 1 (su
// webhook solo manda entregas); ahora lo lee su API (lib/swayp-status-sweep.ts)
// y 112 guías resultaron devoluciones que el Master enseñaba «En tránsito»
// (#KP135009). El resolver lee un campo nuevo (`swayp_state`), así que sube.
//
// v1.21 (29-09-2026): el adelanto mínimo de Agencia se mide con TODO lo
// validado, no solo con la fila `adelanto` (lib/pickup-key.ts), y
// `diferencia_cargada` deja pasar a Preparación. #KP134162 —S/ 10 de adelanto
// + S/ 20 de diferencia validados, siete confirmaciones— seguía en Por
// confirmar · Último intento. Cambia el `payment_state` de filas que nadie
// tocó, así que la versión sube.
//
// v1.20 (29-09-2026): corrige la regla 1 de la v1.19. Ignoraba TODA gestión
// `reroute` sin estado, y en julio el reenvío por Fenix dejaba esa fila en la
// guía madre: cinco pedidos de julio (#KP117144) cayeron en «Preparación · Por
// armar». Ahora solo se ignora en la guía Swayp directa, que es donde nace sin
// reprogramar nada (lib/guide-dates.ts, `directGuide`).
//
// v1.19 (29-09-2026): tres reglas que mueven filas que nadie tocó.
//   1. La guía Swayp directa no es una reprogramación: su gestión `reroute` sin
//      resultado dejaba fecha de reprogramación y 38 pedidos de Lima salían en
//      «Por reprogramar Lima» (32 de provincia en Reproprovincia) sin un solo
//      intento fallido. Salen según su guía; casi todos, a En curso · En
//      tránsito (lib/guide-dates.ts).
//   2. Tanders que no entrega (`RETURNING`/`RETURNED`) abre la recuperación como
//      Aliclik, con 65 días: el pedido va a «Por reprogramar Lima» en vez de
//      «En retorno» o «Devuelto · Por cerrar» (lib/reproprovincia.ts).
//   3. Una salida devuelta no cierra el pedido como Devuelto si otra sigue viva
//      (lib/order-status.ts): 86 reenvíos Swayp de provincia estaban en «Por
//      cerrar» con el reenvío en la calle.
//
// v1.18: una ventana de Reproprovincia que vence sobre un rechazo en la puerta
// cae a Por cerrar · Rechazo no reenviado, no a Recuperación vencida. La otra
// razón se lee «se perdió por no llamar», y aquí no llamar era la regla (§11).
// Mueve 36 pedidos ya vencidos de una razón a la otra, así que la versión sube.
//
// v1.17: un rechazo devuelto con el inventario ya resuelto y la ruta aún
// abierta espera en Por cerrar · Validación de cierre pendiente (antes caía
// en En curso por conservar `dispatched_at`).
//
// v1.16: un rechazo en puerta recibido en oficina (0189) queda en Por cerrar ·
// Devolución pendiente de inventario: la venta terminó y no se reprograma.
//
// v1.15: todo «No entregado» del motorizado propio es Por reprogramar Lima
// salvo «Rechazó el pedido», y se queda ahí también después de volver a la
// oficina (`returned_to_office`) hasta que el paquete vuelva a salir. La
// recepción de la caja en modo `exigir` cuenta como «Lo llevo» (En reparto).
//
// v1.14: el motorizado de Grupo GF mueve la etapa con lo que reporta (MOM
// §29.13, decisión del 22-09-2026). Hasta aquí un pedido propio quedaba en «En
// curso · En tránsito» desde la asignación hasta el cierre de la ruta, aunque
// Roy ya lo hubiera entregado o postergado. Ahora «Lo llevo» → En reparto; la
// parada entregada → Por cerrar · Validación de cierre pendiente; postergada
// (reprogramado, no estaba) → Por reprogramar Lima; el resto de no entregados →
// Por cerrar · Devolución física pendiente. La ruta se sigue liquidando al
// cerrar. Cambia filas que nadie tocó, así que la versión sube.
//
// v1.13: «Recogido sin pago completo» acepta el cobro que Shopify sí registra.
// La alerta preguntaba «¿está pagado?» mirando SOLO comprobantes Yape y la
// pasarela del checkout, y en Agencia el dinero entra por el mostrador de
// Shalom, que no es ninguno de los dos. Medido: 651 pedidos y S/ 111.707 en la
// alerta, de los que 569 (S/ 96.497) están `paid` en Shopify. La versión sube
// para que el cron los reconcilie.
//
// v1.12: el candado del cambio manual cede ante una guía registrada DESPUÉS
// (lib/order-status.ts). Cambia el resultado de filas que nadie tocó —31 con
// registro posterior al override—, así que la versión sube para que el cron las
// reconcilie. La cifra que aquí decía «11 de Agencia con S/ 1.062 recogidos y
// sin cobrar» era una estimación previa al cambio y salió mal: medido sobre el
// resultado real, son 8 pedidos y S/ 1.439.
//
// v1.10: Reproprovincia. Un pedido cuya guía Aliclik terminó sin entregar —con
// el paquete ya fuera— deja de caer en «Por cerrar» como si la venta hubiera
// muerto: mientras dure la ventana (`return_recovery_max_days`) va a «En curso ·
// En gestión Reproprovincia», y al vencer cae a Por cerrar con la razón
// `recuperacion_vencida` escrita. Medido: 920 pedidos en 60 días, 3 salidas
// Swayp, 0 llamadas. La versión sube para que el cron los reconcilie.
//
// v1.9: separa los backfills anteriores al corte operativo de Kapta. Siguen
// visibles y trazables, pero no inflan la cola nueva de «Sin llamar».
//
// v1.8: la cobertura la decide la base (`order_coverage_for`), no una segunda
// implementación en TypeScript que ignoraba el mapa de puntos COD de la 0100.
// Corrige 585 filas que se contradecían —`coverage` provincia_cod contra
// `macro_operation` agencia—, de las cuales 212 estaban congeladas en «Por
// confirmar» esperando un abono que Provincia COD no exige. La versión sube
// para que el cron las reconcilie.
//
// v1.7: el sub-estado de agencia prueba custodia. Mueve 54 pedidos que estaban
// en «Por confirmar» con el paquete ya en manos del courier, así que la versión
// sube para que el cron los reconcilie.
//
// v1.6: el pago exigido pasa a motivo y «Último intento» se deriva de los siete
// días distintos con gestión. Cambia el resultado de filas que nadie tocó, así
// que la versión sube para que el cron las reconcilie.
export const MOM_RESOLUTION_VERSION = "mom-v1.41" as const;

export type OrderMacroStage =
  | "por_confirmar"
  | "preparacion"
  | "por_despachar"
  | "en_curso"
  | "por_cerrar"
  | "finalizado";

export interface MacroStageDef {
  code: OrderMacroStage;
  label: string;
  order: number;
}

export const ORDER_MACRO_STAGES: readonly MacroStageDef[] = [
  { code: "por_confirmar", label: "Por confirmar", order: 1 },
  { code: "preparacion", label: "Preparación", order: 2 },
  { code: "por_despachar", label: "Por despachar", order: 3 },
  { code: "en_curso", label: "En curso", order: 4 },
  { code: "por_cerrar", label: "Por cerrar", order: 5 },
  { code: "finalizado", label: "Finalizado", order: 6 },
] as const;

export type MacroSubstage =
  // Por confirmar
  | "historico_sin_gestion"
  | "sin_llamar"
  | "por_confirmar"
  | "volver_a_contactar"
  | "ultimo_intento"
  // Salió por Swayp desde Por confirmar y Swayp no entregó (v1.24, §11.11).
  | "swayp_no_entrego"
  // Motivos de «Swayp no entregó», no subetapas: dicen por qué volvió.
  | "swayp_rechazo_en_puerta"
  | "swayp_falla_propia"
  // Motivo de Por confirmar, no subetapa: describe QUÉ falta, no en qué punto
  // de la gestión está el pedido. Ver `confirmationSubstage`.
  | "pago_requerido_pendiente"
  // Preparación
  | "por_generar_rotulo"
  | "por_armar"
  | "incidencia_preparacion"
  // Pedido acompañante (MOM §32): sus productos van en la caja de otro pedido,
  // que todavía no salió de la empresa. No tiene caja propia que preparar.
  | "en_caja_de_otro_pedido"
  // Por despachar
  | "listo_para_asignar"
  | "asignado_a_ruta"
  | "en_cotejo"
  | "cotejo_incompleto"
  | "listo_para_recojo"
  | "retirado_del_manifiesto"
  // En curso
  | "recibido_por_courier"
  | "en_transito"
  | "en_destino"
  | "en_reparto"
  | "disponible_para_recojo"
  | "pendiente_pago_diferencia"
  | "por_reprogramar_lima"
  | "gestion_reproprovincia"
  | "salida_swayp_programada"
  | "retorno_solicitado"
  | "en_retorno"
  // Por cerrar
  | "pendiente_liquidacion"
  | "liquidacion_observada"
  | "salida_adicional_activa"
  | "devolucion_fisica_pendiente"
  | "devolucion_pendiente_inventario"
  | "stock_woo_pendiente"
  | "recogido_sin_pago_completo"
  | "recuperacion_vencida"
  | "rechazo_no_reenviado"
  | "entrega_declarada"
  | "indemnizacion_pendiente"
  | "merma_pendiente"
  | "reembolso_pendiente"
  | "devolucion_cliente"
  | "validacion_cierre_pendiente"
  // Finalizado
  | "entregado_cerrado"
  | "recogido_cerrado"
  | "anulado_cerrado"
  | "devuelto_cerrado"
  | "incidencia_cerrada"
  | "merma_cerrada";

/** Orden canónico de subetapas dentro de cada macroetapa del MOM. */
export const MACRO_SUBSTAGES_BY_STAGE: Record<
  OrderMacroStage,
  readonly MacroSubstage[]
> = {
  // `pago_requerido_pendiente` no está aquí a propósito: es un motivo, y como
  // subetapa competía con «Volver a contactar» por el mismo pedido.
  por_confirmar: [
    "sin_llamar",
    "swayp_no_entrego",
    "por_confirmar",
    "volver_a_contactar",
    "ultimo_intento",
    "historico_sin_gestion",
  ],
  preparacion: ["por_generar_rotulo", "por_armar", "incidencia_preparacion", "en_caja_de_otro_pedido"],
  por_despachar: [
    "listo_para_asignar",
    "asignado_a_ruta",
    "en_cotejo",
    "cotejo_incompleto",
    "listo_para_recojo",
    "retirado_del_manifiesto",
  ],
  en_curso: [
    "recibido_por_courier",
    "en_transito",
    "en_destino",
    "en_reparto",
    "disponible_para_recojo",
    "pendiente_pago_diferencia",
    "por_reprogramar_lima",
    "gestion_reproprovincia",
    "salida_swayp_programada",
    "retorno_solicitado",
    "en_retorno",
  ],
  por_cerrar: [
    "pendiente_liquidacion",
    "liquidacion_observada",
    "salida_adicional_activa",
    "devolucion_fisica_pendiente",
    "devolucion_pendiente_inventario",
    "stock_woo_pendiente",
    "recogido_sin_pago_completo",
    "recuperacion_vencida",
    "rechazo_no_reenviado",
    "entrega_declarada",
    "indemnizacion_pendiente",
    "merma_pendiente",
    "reembolso_pendiente",
    "devolucion_cliente",
    "validacion_cierre_pendiente",
  ],
  finalizado: [
    "entregado_cerrado",
    "recogido_cerrado",
    "anulado_cerrado",
    "devuelto_cerrado",
    "incidencia_cerrada",
    "merma_cerrada",
  ],
};

export const MACRO_SUBSTAGE_LABEL: Record<MacroSubstage, string> = {
  historico_sin_gestion: "Histórico sin gestión",
  sin_llamar: "Sin llamar",
  por_confirmar: "Por confirmar",
  volver_a_contactar: "Volver a contactar",
  ultimo_intento: "Último intento",
  swayp_no_entrego: "Swayp no entregó",
  swayp_rechazo_en_puerta: "Rechazó a Swayp en la puerta",
  swayp_falla_propia: "Falla de Swayp, no de la clienta",
  pago_requerido_pendiente: "Pago requerido pendiente",
  por_generar_rotulo: "Por generar rótulo",
  por_armar: "Por armar",
  incidencia_preparacion: "Incidencia de preparación",
  en_caja_de_otro_pedido: "Viaja en la caja de otro pedido",
  listo_para_asignar: "Listo para asignar",
  asignado_a_ruta: "Asignado a ruta",
  en_cotejo: "En cotejo",
  cotejo_incompleto: "Cotejo incompleto",
  listo_para_recojo: "Listo para recojo",
  retirado_del_manifiesto: "Retirado del manifiesto",
  recibido_por_courier: "Recibido por courier",
  en_transito: "En tránsito",
  en_destino: "En destino",
  en_reparto: "En reparto",
  disponible_para_recojo: "Disponible para recojo",
  pendiente_pago_diferencia: "Pendiente de pago de diferencia",
  por_reprogramar_lima: "Por reprogramar Lima",
  gestion_reproprovincia: "En gestión Reproprovincia",
  salida_swayp_programada: "Salida Swayp programada",
  retorno_solicitado: "Retorno solicitado",
  en_retorno: "En retorno",
  pendiente_liquidacion: "Pendiente de liquidación",
  liquidacion_observada: "Liquidación observada",
  salida_adicional_activa: "Salida adicional activa",
  devolucion_fisica_pendiente: "Devolución física pendiente",
  devolucion_pendiente_inventario: "Devolución pendiente de inventario",
  stock_woo_pendiente: "Venta terminada · stock pendiente en WooCommerce",
  recogido_sin_pago_completo: "Recogido sin pago completo",
  recuperacion_vencida: RECOVERY_LABEL.vencida,
  rechazo_no_reenviado: RECOVERY_LABEL.rechazo_no_reenviado,
  entrega_declarada: "Entrega declarada · confirmar cobro",
  indemnizacion_pendiente: "Indemnización pendiente",
  merma_pendiente: "Merma pendiente",
  reembolso_pendiente: "Reembolso pendiente",
  devolucion_cliente: "Devolución del cliente",
  validacion_cierre_pendiente: "Validación de cierre pendiente",
  entregado_cerrado: "Entregado y cerrado",
  recogido_cerrado: "Recogido y cerrado",
  anulado_cerrado: "Anulado y cerrado",
  devuelto_cerrado: "Devuelto y conciliado",
  incidencia_cerrada: "Incidencia cerrada",
  merma_cerrada: "Merma cerrada",
};

/**
 * Las subetapas desde las que un pedido puede entrar en la ruta de un
 * motorizado. Son las tres en las que el paquete está bajo custodia de la
 * empresa y no comprometido en otro sitio:
 *
 *   `listo_para_asignar`       armado y esperando ruta (§6.3).
 *   `retirado_del_manifiesto`  se sacó de una ruta con motivo; vuelve al pool.
 *   `por_reprogramar_lima`     un no entregado de Lima espera segundo intento
 *                              (§830). El panel de reintentos lo ofrece cuando
 *                              hay parada fallida; esto lo cubre también cuando
 *                              el fallo llegó por estado del courier.
 *
 * Deliberadamente FUERA: `asignado_a_ruta` y `en_cotejo` (ya van en otra),
 * `listo_para_recojo` (lo recoge la clienta en agencia) y todo `preparacion`
 * (el paquete todavía no existe físicamente).
 */
export const SUBETAPAS_ASIGNABLES_A_RUTA: readonly MacroSubstage[] = [
  "listo_para_asignar",
  "retirado_del_manifiesto",
  "por_reprogramar_lima",
] as const;

const MACRO_STAGE_LABEL = new Map(ORDER_MACRO_STAGES.map((stage) => [stage.code, stage.label]));

export function macroStageLabel(code: string | null | undefined): string {
  return MACRO_STAGE_LABEL.get(code as OrderMacroStage) ?? code ?? "—";
}

export function macroSubstageLabel(code: string | null | undefined): string {
  return code && code in MACRO_SUBSTAGE_LABEL
    ? MACRO_SUBSTAGE_LABEL[code as MacroSubstage]
    : code ?? "—";
}

export type OperationKind = "lima" | "provincia_cod" | "agencia" | "desconocida";

export interface MacroOrderSnapshot {
  created_at: string | null;
  /** Corte por tienda; los backfills anteriores no son trabajo nuevo. */
  confirmation_activation_date?: string | null;
  cancelled_at: string | null;
  financial_status: string | null;
  /** `orders.total_refunded`. Un reembolso deshace el cobro. */
  total_refunded?: number | null;
  shipping_mode: string | null;
  /** Clasificación operativa materializada por la matriz de cobertura. */
  coverage?: string | null;
  region: string | null;
  province: string | null;
  district: string | null;
}

export interface MacroGuideSnapshot {
  id: string;
  courier: string;
  delivery_status: string;
  attempts: number;
  assigned_at: string | null;
  dispatched_at: string | null;
  out_for_delivery_at: string | null;
  rescheduled_at: string | null;
  returned_at: string | null;
  pickup_state: string | null;
  /** no_iniciado | rotulo_generado | en_armado | listo_despacho | incidencia */
  preparation_state?: string | null;
  /** empresa | courier | retorno | devuelto */
  custody_state?: string | null;
  /** Etiqueta cruda de Aliclik: única fuente de «terminó sin entregar». */
  reported_status?: string | null;
  /** Estado crudo de Swayp: su Devolución (8/9/12) es un «no entregó». */
  swayp_state?: number | null;
  /** Ancla de la ventana de Reproprovincia (el barrido la sella al anular). */
  closed_at?: string | null;
  updated_at?: string | null;
  /** Cuándo nació la salida: una parada del cuaderno anterior no es suya. */
  created_at?: string | null;
  /**
   * La salida es de OTRO pedido y este viaja dentro (pedido acompañante, MOM
   * §32). Decide su estado igual que una propia, salvo mientras la caja sigue
   * en la empresa: ahí no hay nada que este pedido tenga que preparar.
   */
  borrowed?: boolean;
}

export interface MacroEventSnapshot {
  kind: string;
  source?: string | null;
  new_status?: string | null;
  occurred_at: string;
  /** Salida física concreta a la que pertenece el hecho, cuando aplica. */
  shipment_id?: string | null;
  reason?: string | null;
  note?: string | null;
  payload?: Record<string, unknown> | null;
}

export interface LegacyOrderStateSnapshot {
  general: string;
  operational: string;
  since: string | null;
}

export interface ResolveMacroStageInput {
  order: MacroOrderSnapshot;
  guides: readonly MacroGuideSnapshot[];
  events: readonly MacroEventSnapshot[];
  legacy: LegacyOrderStateSnapshot;
  paymentState?: string | null;
  /** Días de la ventana de Reproprovincia (`return_recovery_max_days`). */
  recoveryWindowDays?: number;
  /**
   * La operación con la que el estado (`resolveOrderState`) abrió la recuperación, la misma para los dos: con `"lima"`
   * la no entrega de Aliclik que vuelve cuenta (owner, 02-12-2026). Sin ella, la que resuelve la macroetapa.
   */
  recoveryOperation?: string | null;
  /** Ahora, inyectable para tests. */
  now?: string;
}

export interface ResolvedMacroStage {
  stage: OrderMacroStage;
  substage: MacroSubstage;
  since: string | null;
  /** Motivos abiertos. Puede haber más de uno en Por cerrar. */
  reasons: MacroSubstage[];
  operation: OperationKind;
  version: typeof MOM_RESOLUTION_VERSION;
}

function normalize(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

const AGENCY_COURIERS = new Set(["shalom", "olva"]);

/** Clasificación base de modalidad. La decisión concreta del courier pertenece
 * al motor de rutas de Fase 3; aquí solo separamos Lima, Provincia COD y Agencia. */
export function classifyOperation(
  order: Pick<MacroOrderSnapshot, "shipping_mode" | "coverage" | "region" | "province" | "district">,
  guides: readonly Pick<MacroGuideSnapshot, "courier">[] = [],
): OperationKind {
  if (
    normalize(order.shipping_mode) === "agency" ||
    guides.some((guide) => AGENCY_COURIERS.has(normalize(guide.courier)))
  ) {
    return "agencia";
  }
  // Protección inmediata mientras el histórico materializado se recalcula: vale
  // para las NUEVE provincias no metropolitanas de Lima, no solo para Cañete.
  // Un pedido de Barranca con `coverage: "lima"` ya guardado seguiría cayendo en
  // reparto propio si esto se fiara del campo materializado.
  if (isNonMetroLimaLocation(order)) return "agencia";
  const coverage = normalize(order.coverage);
  if (coverage === "lima") return "lima";
  if (coverage === "provincia_cod") return "provincia_cod";
  if (coverage === "agencia") return "agencia";
  const geo = `${normalize(order.region)} ${normalize(order.province)}`;
  if (/\b(lima|callao)\b/.test(geo)) return "lima";
  if (normalize(order.shipping_mode) === "cod") return "provincia_cod";
  // Muchos pedidos históricos de Shopify no traen `shipping_mode`. Una
  // geografía no-Lima sigue siendo Provincia COD; Agencia se vuelve explícita
  // cuando el equipo elige Shalom u Olva.
  if (geo.trim()) return "provincia_cod";
  return "desconocida";
}

function latestEvent(
  events: readonly MacroEventSnapshot[],
  kinds: readonly string[],
): MacroEventSnapshot | null {
  const allowed = new Set(kinds);
  let latest: MacroEventSnapshot | null = null;
  for (const event of events) {
    if (!allowed.has(event.kind)) continue;
    if (!latest || event.occurred_at > latest.occurred_at) latest = event;
  }
  return latest;
}

function isWorkflowOpen(
  events: readonly MacroEventSnapshot[],
  starts: readonly string[],
  closes: readonly string[],
): boolean {
  const opened = latestEvent(events, starts);
  if (!opened) return false;
  const closed = latestEvent(events, closes);
  return !closed || closed.occurred_at < opened.occurred_at;
}

function isShipmentWorkflowOpen(
  events: readonly MacroEventSnapshot[],
  shipmentId: string,
  starts: readonly string[],
  closes: readonly string[],
): boolean {
  return isWorkflowOpen(
    events.filter((event) => event.shipment_id === shipmentId),
    starts,
    closes,
  );
}

function isAnyShipmentWorkflowOpen(
  events: readonly MacroEventSnapshot[],
  starts: readonly string[],
  closes: readonly string[],
): boolean {
  const shipmentIds = [
    ...new Set(
      events
        .filter((event) => starts.includes(event.kind) && event.shipment_id)
        .map((event) => event.shipment_id as string),
    ),
  ];
  // Compatibilidad con hechos antiguos que todavía no estaban vinculados a
  // una salida. Los hechos nuevos siempre deben llevar shipment_id.
  if (!shipmentIds.length) return isWorkflowOpen(events, starts, closes);
  return shipmentIds.some((shipmentId) =>
    isShipmentWorkflowOpen(events, shipmentId, starts, closes),
  );
}

function latestShipmentEvent(
  events: readonly MacroEventSnapshot[],
  shipmentId: string,
  kinds: readonly string[],
): MacroEventSnapshot | null {
  const allowed = new Set(kinds);
  let latest: MacroEventSnapshot | null = null;
  for (const event of events) {
    if (event.shipment_id !== shipmentId || !allowed.has(event.kind)) continue;
    if (!latest || event.occurred_at > latest.occurred_at) latest = event;
  }
  return latest;
}

function inventoryResolvedForGuide(
  guide: MacroGuideSnapshot,
  events: readonly MacroEventSnapshot[],
): boolean {
  const resolution = latestShipmentEvent(
    events,
    guide.id,
    ["inventory_reconciled", "merma_closed"],
  );
  if (!resolution) return false;
  return !guide.returned_at || resolution.occurred_at >= guide.returned_at;
}

function maxIso(...values: (string | null | undefined)[]): string | null {
  let best: string | null = null;
  for (const value of values) {
    if (value && (!best || value > best)) best = value;
  }
  return best;
}

/**
 * Sub-estados de agencia que solo pueden darse con el paquete YA fuera de la
 * empresa. `pendiente_de_envio` es el único que queda fuera: es el estado con el
 * que nace una guía recién emitida, antes de dejar el bulto en la agencia.
 */
const PICKUP_STATES_IN_CUSTODY = new Set([
  "registrado_en_agencia",
  "en_transito",
  "disponible_para_recojo",
  "cliente_notificado",
  "pendiente_de_recojo",
  "proximo_a_vencer",
  "en_reparto",
  "recogido",
  "retorno_iniciado",
  "devuelto_al_origen",
]);

/**
 * ¿El paquete salió de la empresa? Se exporta porque la recepción de
 * devoluciones hace la misma pregunta («¿hay algo que recibir?») y tiene que
 * contestarla igual que el Master.
 */
export function hasExternalCustody(
  guide: Pick<MacroGuideSnapshot, "custody_state" | "dispatched_at" | "out_for_delivery_at" | "delivery_status" | "pickup_state">,
): boolean {
  return (
    guide.custody_state === "courier" ||
    guide.custody_state === "retorno" ||
    Boolean(guide.dispatched_at || guide.out_for_delivery_at) ||
    ["en_ruta", "entregado", "transferido"].includes(guide.delivery_status) ||
    // EL SUB-ESTADO TAMBIÉN PRUEBA CUSTODIA, y sin esto el MOM se contradecía.
    //
    // Una guía de Shalom en la agencia de DESTINO tiene `delivery_status:
    // "pendiente"` a propósito: sigue viva esperando a que el cliente la
    // recoja, y así lo exige el flujo de la clave. Pero mirando solo ese campo
    // no se distingue de una guía que aún no ha salido, y el paquete caía en
    // «Por confirmar · Sin llamar» —con su guía emitida, en destino y la clave
    // ya entregada—. Eran 45 de los 50 paquetes esperando en agencia.
    //
    // Estas guías tampoco traen `dispatched_at` ni `custody_state: "courier"`:
    // las crea la API y el rastreo solo escribe estado y sub-estado.
    PICKUP_STATES_IN_CUSTODY.has(guide.pickup_state ?? "")
  );
}

function hasReturned(guide: MacroGuideSnapshot): boolean {
  return guide.custody_state === "devuelto" || Boolean(guide.returned_at);
}

/**
 * Salió con un motorizado de GF Courier y GF ya cerró la guía (`CANCELLED`): la
 * caja está en su almacén aunque nadie la haya recibido en Kapta (MOM §29.17,
 * 26-12-2026). No es `hasReturned`: no hay sello de recepción, así que ni
 * prueba el reingreso a stock ni cierra nada sola.
 */
function backAtGfWarehouse(guide: MacroGuideSnapshot): boolean {
  return (
    hasExternalCustody(guide) &&
    !hasReturned(guide) &&
    gfBoxClosed({ courier: guide.courier, deliveryStatus: guide.delivery_status, reportedStatus: guide.reported_status })
  );
}

function isActiveGuide(guide: MacroGuideSnapshot): boolean {
  return !hasReturned(guide) && ["pendiente", "en_ruta"].includes(guide.delivery_status);
}

/**
 * Viva y trabajándose: no la salida propia reemplazada que el motorizado
 * todavía tiene (v1.26, «Sacar con salida nueva»; `replaced` es
 * `replacedOutputIds` de los eventos). Esa sigue activa —está fuera y no se
 * puede finalizar el pedido—, pero el pedido ya sigue a otra. Una en `retorno`
 * por «Solicitar devolución», sin el evento, se sigue trabajando como siempre.
 */
function isWorkingGuide(guide: MacroGuideSnapshot, replaced: ReadonlySet<string>): boolean {
  return isActiveGuide(guide) && !isReplacedOwnOutput(guide, replaced);
}

function isReadyAtCompany(guide: MacroGuideSnapshot): boolean {
  return guide.preparation_state === "listo_despacho" && !hasExternalCustody(guide);
}

function hasPaymentComplete(paymentState: string | null | undefined): boolean {
  return paymentState === "pago_completo";
}

/**
 * ¿Hay ALGÚN rastro de que el dinero entró? Deliberadamente más laxo que
 * `hasPaymentComplete`, y solo para la alerta de cobranza.
 *
 * NO ES LA MISMA PREGUNTA que «cuánto cobra el motorizado en la puerta», que
 * contesta `expectedCollectAmount` (lib/order-paid.ts) y que NO se toca. Esa es
 * estricta a propósito desde el 10-09-2026 —solo la pasarela confirmada del
 * checkout cuenta— porque equivocarse allí manda al repartidor a cobrar S/ 0 de
 * algo impago y el dinero no vuelve. Acá el error es al revés y cuesta mucho
 * menos: perseguir a una clienta que ya pagó. Por eso las dos preguntas pueden
 * —y deben— contestarse distinto.
 *
 * QUÉ PASABA. La alerta miraba SOLO los comprobantes Yape (`order_payments`) y
 * la pasarela. En Agencia la clienta paga en el mostrador de Shalom: ni Yape ni
 * pasarela. Ese dinero no tenía por dónde entrar, así que la alerta se encendía
 * sobre pedidos cobrados y llevaba meses siendo casi todo ruido.
 *
 * MEDIDO CONTRA PRODUCCIÓN (14-09-2026). 651 pedidos en la alerta por S/ 111.707,
 * de los que 569 (S/ 96.497) están `paid` en Shopify. Sin rastro de cobro en
 * ningún sitio quedan 80 (S/ 15.022) y 2 `voided` (S/ 188).
 *
 * POR QUÉ `financial_status` VALE ACÁ, y no es una corazonada. En Agencia el
 * campo sigue al recojo casi perfectamente:
 *
 *     recogido · por cerrar      722 pedidos → 633 `paid`   87,7 %
 *     recogido · finalizado      556 pedidos → 497 `paid`   89,4 %
 *     NO entregado · finalizado 1.642 pedidos →   0 `paid`    0,0 %
 *     NO entregado · en curso     323 pedidos →  19 `paid`    5,9 %
 *     NO entregado · por confirmar 200 pedidos →  8 `paid`    4,0 %
 *
 * Cero en los 1.642 anulados o devueltos. Y `paid` no es el valor por defecto:
 * solo el 9-10 % de los pedidos de cada mes lo tiene. En esta operación ese
 * campo ES el registro de que el dinero entró al recoger.
 *
 * EL REEMBOLSO SE GUARDA aunque hoy no haya ninguno en la base (medido: cero
 * filas con `total_refunded > 0`). Si el dinero volvió, el pedido vuelve a estar
 * por cobrar, que es justo lo que esta alerta existe para decir.
 *
 * DÓNDE NO SE USA, Y NO ES UN OLVIDO. `agencyPaymentReady` —el abono que exige
 * Agencia para pasar a Preparación, §6.1— sigue con `hasPaymentComplete` a
 * secas. Ahí el pedido todavía NO se ha recogido, así que `paid` no puede
 * significar «lo cobró el mostrador»; de hecho el 46,8 % de los pedidos de
 * Agencia en Preparación ya están `paid` por otras vías. Aflojarla dejaría salir
 * a despacho pedidos sin el abono exigido, que es lo contrario de lo que hace.
 *
 * El rastreo de Shalom también la usa (03-10-2026): un «entregado» sin cobro y
 * sin clave entregada es el retorno, y «sin cobro» tiene que significar lo
 * mismo que en la alerta que ese retorno encendía.
 */
export function hasCollectionEvidence(
  paymentState: string | null | undefined,
  order: Pick<MacroOrderSnapshot, "financial_status" | "total_refunded">,
): boolean {
  if (hasPaymentComplete(paymentState)) return true;
  if (normalize(order.financial_status) !== "paid") return false;
  const refunded = order.total_refunded ?? 0;
  return !(Number.isFinite(refunded) && refunded > 0);
}

/**
 * ¿El abono exigido por Agencia deja pasar al pedido? (§6.1: «Agencia queda
 * confirmada solo cuando el pago exigido ha sido validado»).
 *
 * Se exporta porque quien REGISTRA la confirmación necesita la misma respuesta
 * que quien la resuelve: si no, la mesa diría «pasa a Preparación» sobre un
 * pedido que se va a quedar en confirmación esperando el depósito.
 */
export function agencyPaymentReady(
  operation: OperationKind,
  paymentState: string | null | undefined,
): boolean {
  if (operation !== "agencia") return true;
  // `diferencia_cargada` también: `paymentState` solo lo devuelve con el mínimo
  // ya validado, y lo que queda en revisión es saldo. Sin él, cargar la
  // diferencia de un pedido ya en Preparación lo devolvía a Por confirmar hasta
  // que alguien la validara. Es la misma lista que usan el rótulo de Shalom y
  // la compuerta de Aliclik.
  return (
    hasPaymentComplete(paymentState) ||
    paymentState === "adelanto_validado" ||
    paymentState === "diferencia_cargada"
  );
}

/**
 * Hechos que prueban que un motorizado se llevó el paquete aunque no exista la
 * salida: las paradas del cuaderno pueden no tener `shipment_id`. Es la misma
 * lista que `DEPARTURE_EVENT_KINDS` (lib/dispatch-day.ts); no se importa de allí
 * porque ese módulo importa este.
 */
const RIDER_DEPARTURE_KINDS = new Set([
  "pickup_checked",
  "stop_reported",
  "returned_to_office",
  "delivered_unconfirmed_pickup",
]);

/**
 * ¿Lo pagó completo directo a la tienda, sin courier que cobre? (v1.25, MOM §6.5)
 *
 * La liquidación existe para rendir el dinero que cobró un courier o un
 * motorizado y descontarle su costo de envío (§14). Si la clienta le pagó a la
 * tienda y nadie llevó el paquete, ninguna de las dos cosas existe: no hay dinero
 * en manos de nadie ni flete que netear. Exigir `liquidation_closed` dejaba el
 * pedido para siempre en «Por cerrar · Pendiente de liquidación», porque esa
 * firma no llega nunca —y a mano tampoco: el cierre de liquidación del drawer
 * pide un costo logístico que sin salida no hay—. Medido el 09-10-2026: 28
 * pedidos y S/ 4.838,70, todos provincia COD marcados «entregado» a mano, sin
 * fila en `shipments` y con los Yape validados o la pasarela del checkout.
 *
 * Las tres condiciones son estrictas a propósito:
 *
 *  - NINGUNA salida, ni propia ni prestada (pedido acompañante, §32): con una,
 *    hubo un courier que pudo cobrar, y manda la liquidación de siempre. Tampoco
 *    una guía anulada antes de salir: sigue siendo una salida y queda como hoy.
 *  - NINGUNA parada de motorizado (`RIDER_DEPARTURE_KINDS`), por lo mismo.
 *  - `pago_completo` —comprobantes validados que cubren el total, o la pasarela
 *    confirmada del checkout—, y sin reembolso. NO `hasCollectionEvidence`: el
 *    `paid` de Shopify sin comprobante vale para el mostrador de Agencia, pero
 *    aquí sería dar por cobrado algo que nadie en Kapta validó. Los comprobantes
 *    de cobro del courier (`cobro_courier`) solo existen con una salida, y la
 *    primera condición ya los deja fuera.
 */
export function pagadoDirectoSinCourier(
  input: Pick<ResolveMacroStageInput, "order" | "guides" | "events" | "paymentState">,
): boolean {
  if (input.guides.length) return false;
  if (input.events.some((event) => RIDER_DEPARTURE_KINDS.has(event.kind))) return false;
  if (!hasPaymentComplete(input.paymentState)) return false;
  const refunded = input.order.total_refunded ?? 0;
  return !(Number.isFinite(refunded) && refunded > 0);
}

function finalResultSubstage(legacy: LegacyOrderStateSnapshot, operation: OperationKind): MacroSubstage {
  if (legacy.general === "entregado") {
    return operation === "agencia" ? "recogido_cerrado" : "entregado_cerrado";
  }
  if (legacy.general === "devuelto") return "devuelto_cerrado";
  if (legacy.general === "anulado") return "anulado_cerrado";
  return "incidencia_cerrada";
}

function result(
  stage: OrderMacroStage,
  substage: MacroSubstage,
  since: string | null,
  operation: OperationKind,
  reasons: MacroSubstage[] = [],
): ResolvedMacroStage {
  return {
    stage,
    substage,
    since,
    reasons: reasons.length ? [...new Set(reasons)] : [],
    operation,
    version: MOM_RESOLUTION_VERSION,
  };
}

function closingReasons(input: ResolveMacroStageInput): MacroSubstage[] {
  const { guides, events, legacy, paymentState } = input;
  const reasons: MacroSubstage[] = [];
  const operation = classifyOperation(input.order, guides);
  // Nadie escribe `delivery_status = entregado` en una salida de motorizado
  // propio: su verdad es la parada. Si el motorizado la reportó entregada, la
  // salida cuenta como entregada (v1.14): ni es «una salida adicional activa»
  // ni un paquete «fuera sin cerrar». Sin esto, todo pedido de Grupo GF caía
  // en Devolución física pendiente al cerrar la ruta.
  const riderDelivered = (guide: MacroGuideSnapshot) => gfRiderSignal(events, guide)?.signal === "entregado";
  // La salida reemplazada (v1.26) no es «adicional activa»: si el pedido se
  // entregó con la nueva, lo que falta es que vuelva (`closedOutside`).
  const replaced = replacedOutputIds(events);
  const active = guides.filter((guide) => isWorkingGuide(guide, replaced) && !riderDelivered(guide));
  const delivered = guides.some((guide) => guide.delivery_status === "entregado" || riderDelivered(guide));
  const closedOutside = guides.filter(
    (guide) =>
      hasExternalCustody(guide) &&
      !hasReturned(guide) &&
      guide.delivery_status !== "entregado" &&
      !backAtGfWarehouse(guide) &&
      !riderDelivered(guide),
  );
  const returnedGuides = guides.filter(hasReturned);

  if (legacy.general === "entregado" && active.length) reasons.push("salida_adicional_activa");
  const commercialCancelled = Boolean(legacySaleCancelledAt(events));
  // Venta anulada (owner, 13-11-2026, #KP141229): la caja que sigue afuera es
  // «Devolución física pendiente» (`closedOutside`, abajo), no una salida
  // adicional. Solo la que sigue en la empresa es «Salida adicional activa».
  if (commercialCancelled && active.some((guide) => !hasExternalCustody(guide))) reasons.push("salida_adicional_activa");
  if (
    legacy.general === "entregado" &&
    operation === "agencia" &&
    !hasCollectionEvidence(paymentState, input.order)
  ) {
    reasons.push("recogido_sin_pago_completo");
  }
  if (
    ["anulado", "entregado", "devuelto"].includes(legacy.general) &&
    closedOutside.length
  ) {
    reasons.push("devolucion_fisica_pendiente");
  }
  // La caja que GF ya cerró volvió igual que una recibida: en un pedido que no
  // se entregó falta su reingreso a stock (o la merma), que confirma almacén.
  if (
    ["anulado", "devuelto"].includes(legacy.general) &&
    [...returnedGuides, ...guides.filter(backAtGfWarehouse)].some(
      (guide) => !inventoryResolvedForGuide(guide, events),
    )
  ) {
    reasons.push("devolucion_pendiente_inventario");
  }
  // La caja reemplazada (v1.26) vuelve a stock aunque el pedido se haya
  // entregado con la nueva: se desarma y se registra el reingreso.
  if (
    legacy.general === "entregado" &&
    returnedGuides.some((guide) => replaced.has(guide.id) && !inventoryResolvedForGuide(guide, events))
  ) {
    reasons.push("devolucion_pendiente_inventario");
  }
  // Fue recuperable y nadie lo trabajó a tiempo. Se escribe la razón para que
  // «Por cerrar» no sea el mismo balde que un pedido que jamás pudo reenviarse:
  // es la única forma de medir cuánto se pierde por no llamar. Si el último
  // intento fue un rechazo en la puerta, la razón es otra: no reenviarlo es la
  // regla del §11, no una pérdida (`expiredRecoveryKind`).
  //
  // No con el pedido anulado en Shopify (v1.23): esa decisión la tomó una
  // persona y gana, así que no hubo nada que recuperar. Sin esto la razón no se
  // apagaba nunca y el pedido se quedaba en Por cerrar aun con la caja devuelta
  // y el inventario conciliado (9 de Aliclik el 30-09-2026).
  if (["anulado", "devuelto"].includes(legacy.general) && !input.order.cancelled_at) {
    const window = recoveryWindow(
      guides,
      events,
      input.now ?? new Date().toISOString(),
      input.recoveryWindowDays,
      input.recoveryOperation,
    );
    if (window?.expired) {
      reasons.push(
        expiredRecoveryKind(window) === "rechazo_no_reenviado"
          ? "rechazo_no_reenviado"
          : "recuperacion_vencida",
      );
    }
  }
  if (isWorkflowOpen(events, ["liquidation_observed"], ["liquidation_closed"])) {
    reasons.push("liquidacion_observada");
  }
  if (isWorkflowOpen(events, ["refund_requested"], ["refund_completed"])) {
    reasons.push("reembolso_pendiente");
  }
  // `courier_loss_declared` (MOM §8.3): quien resolvió un duplicado declaró que
  // el courier perdió esta salida. Abre la indemnización igual que la solicitud
  // formal; finanzas la completa con monto y la resuelve por la misma puerta.
  if (isAnyShipmentWorkflowOpen(events, ["indemnity_requested", "courier_loss_declared"], ["indemnity_resolved"])) {
    reasons.push("indemnizacion_pendiente");
  }
  // ENTREGA DECLARADA (MOM §8.3). Una persona dijo que el cliente recibió una
  // salida que el courier no reportó entregada. La guía no se toca —esa verdad
  // es del courier—, pero el pedido no puede seguir «en curso»: si se entregó,
  // hay un cobro que reclamar. Se cierra cuando el pedido pasa a `entregado`
  // (el courier lo reporta, o un responsable lo confirma) o cuando un
  // responsable fija el estado a mano después de la declaración, también si
  // la declaración resultó falsa. Sin esa salida sería otro pedido atascado.
  {
    const declared = latestEvent(events, ["delivery_declared"]);
    const decided = latestEvent(events, ["status_override"]);
    if (
      declared &&
      legacy.general !== "entregado" &&
      !input.order.cancelled_at &&
      (!decided || decided.occurred_at < declared.occurred_at)
    ) {
      reasons.push("entrega_declarada");
    }
  }
  if (isWorkflowOpen(events, ["merma_pending"], ["merma_closed"])) {
    reasons.push("merma_pendiente");
  }
  if (isWorkflowOpen(events, ["customer_return_started"], ["customer_return_resolved"])) {
    reasons.push("devolucion_cliente");
  }

  // Pagado completo a la tienda y sin courier (v1.25): no hay nada que liquidar.
  // Una liquidación observada sigue frenando: alguien la abrió y la cierra él.
  // Solo donde se exige liquidación: Agencia no la espera y esta regla no la
  // toca (sin salida sigue en Validación de cierre pendiente, como antes).
  const sinLiquidacion =
    legacy.general === "entregado" && operation !== "agencia" && pagadoDirectoSinCourier(input);
  const liquidationClosed = latestEvent(events, ["liquidation_closed"]);
  // Cancelar la venta no liquida los fletes de una caja que sí salió.
  if (commercialCancelled && operation !== "agencia" && guides.some(hasExternalCustody) && !liquidationClosed &&
      !reasons.includes("liquidacion_observada")) reasons.push("pendiente_liquidacion");
  if (
    legacy.general === "entregado" &&
    operation !== "agencia" &&
    !liquidationClosed &&
    !sinLiquidacion &&
    !reasons.includes("liquidacion_observada")
  ) {
    // Sin la firma de la liquidación no se declara un cierre financiero.
    reasons.push("pendiente_liquidacion");
  }

  // Un retorno reclamado después de un resultado terminal sigue abierto aunque
  // todavía no haya `returned_at` en la guía.
  if (
    ["anulado", "entregado", "devuelto"].includes(legacy.general) &&
    isAnyShipmentWorkflowOpen(events, ["return_started", "return_requested"], ["returned", "return_received"])
  ) {
    reasons.push("devolucion_fisica_pendiente");
  }

  // Reabrir no debe cerrarse de inmediato por las mismas señales terminales
  // históricas. El expediente queda en validación hasta un nuevo cierre humano.
  const reopened = latestEvent(events, ["order_reopened"]);
  const finalized = latestEvent(events, ["order_finalized"]);
  if (reopened && (!finalized || reopened.occurred_at > finalized.occurred_at)) {
    reasons.push("validacion_cierre_pendiente");
  }

  // `delivered` puede venir de order_events aun sin guía entregada; se conserva
  // para dejar explícito que el cierre depende de la fuente financiera. Sin
  // courier, esa fuente es el pago validado a la tienda (v1.25), y ya está.
  if (legacy.general === "entregado" && !delivered && !sinLiquidacion && !reasons.length) {
    reasons.push("validacion_cierre_pendiente");
  }
  return [...new Set(reasons)];
}

/**
 * En qué punto de la gestión está un pedido Por confirmar.
 *
 * La subetapa responde «¿qué toca hacer con la llamada?» y el pago exigido por
 * Agencia responde «¿qué falta para poder avanzar?». Son dos preguntas, y por
 * eso el pago viaja como MOTIVO y no como una quinta subetapa.
 *
 * Cuando era subetapa, competía con las demás por el mismo pedido y perdía por
 * orden de evaluación: una Agencia sin abono aparecía en «Pago requerido
 * pendiente» hasta que alguien agendaba el próximo contacto, y ahí saltaba a
 * «Volver a contactar» sin que el pago hubiera cambiado en nada. Se leía como
 * si el pedido hubiera avanzado. Ahora el pedido siempre se ve donde está la
 * gestión —Por confirmar o Volver a contactar— y arrastra el motivo del abono
 * mientras siga sin validarse; si el cliente no abona en la fecha pactada, se
 * vuelve a llamar sin que la etiqueta cambie de lugar.
 */
function confirmationSubstage(
  input: ResolveMacroStageInput,
  agencyPaymentReady: boolean,
): { substage: MacroSubstage; since: string | null; reasons: MacroSubstage[] } {
  const { events, order } = input;
  const followup = latestEvent(events, [...CONFIRMATION_FOLLOWUP_KINDS]);
  const contact = latestEvent(events, [...CONFIRMATION_CONTACT_KINDS]);

  // Antes del primer contacto no hay a quién pedirle el abono: marcarlo sería
  // ruido sobre pedidos que todavía nadie llamó.
  const reasons: MacroSubstage[] =
    !agencyPaymentReady && (followup || contact) ? ["pago_requerido_pendiente"] : [];

  // «Último intento» se DERIVA de los siete días distintos con gestión, no de
  // una marca que alguien tenga que acordarse de poner. Contar días desde el
  // primer contacto sería otra cosa: si se llamó el 20, el 22, el 25 y el 28,
  // van cuatro días de siete, no nueve.
  if (reachedLastAttempt(events)) {
    const explicit = latestEvent(events, [...CONFIRMATION_LAST_ATTEMPT_KINDS]);
    const since = explicit?.occurred_at ?? contact?.occurred_at ?? order.created_at;
    return { substage: "ultimo_intento", since, reasons };
  }

  // Gana el hecho más reciente, no el orden en que están escritas estas líneas.
  // Un intento posterior sin compromiso de fecha devuelve el pedido a Por
  // confirmar: el compromiso viejo ya no describe nada. El empate lo gana el
  // seguimiento porque se graba junto al intento que lo pactó.
  if (followup && (!contact || followup.occurred_at >= contact.occurred_at)) {
    return { substage: "volver_a_contactar", since: followup.occurred_at, reasons };
  }
  if (contact) return { substage: "por_confirmar", since: contact.occurred_at, reasons };
  if (
    order.created_at &&
    order.confirmation_activation_date &&
    limaDayKey(order.created_at) < order.confirmation_activation_date
  ) {
    return { substage: "historico_sin_gestion", since: order.created_at, reasons };
  }
  return { substage: "sin_llamar", since: order.created_at, reasons };
}

function dispatchSubstage(events: readonly MacroEventSnapshot[]): { substage: MacroSubstage; since: string | null } {
  const candidates: { kinds: string[]; substage: MacroSubstage }[] = [
    { kinds: ["manifest_removed"], substage: "retirado_del_manifiesto" },
    { kinds: ["manifest_mismatch"], substage: "cotejo_incompleto" },
    { kinds: ["manifest_check_started"], substage: "en_cotejo" },
    { kinds: ["office_check_completed", "ready_for_pickup"], substage: "listo_para_recojo" },
    { kinds: ["route_assigned", "manifest_added", "courier_assigned"], substage: "asignado_a_ruta" },
  ];
  let best: { event: MacroEventSnapshot; substage: MacroSubstage } | null = null;
  for (const candidate of candidates) {
    const event = latestEvent(events, candidate.kinds);
    if (event && (!best || event.occurred_at > best.event.occurred_at)) {
      best = { event, substage: candidate.substage };
    }
  }
  return best
    ? { substage: best.substage, since: best.event.occurred_at }
    : { substage: "listo_para_asignar", since: null };
}

/** Salida de motorizado propio (Grupo GF Courier). */
function isOwnCourier(courier: string | null | undefined): boolean {
  return (courier ?? "").trim().toLowerCase() === "propio";
}

export type GfRiderSignal = "lo_lleva" | "entregado" | "postergado";

/**
 * v1.23 (30-09-2026): todo «No entregado» es reprogramable, también «Rechazó el
 * pedido». Hasta la v1.22 el rechazo cerraba la venta (v1.15) y el pedido iba a
 * «Por cerrar» aunque siguiera vivo en Shopify. Regla del owner: en Lima solo la
 * entrega lleva a cerrar y solo la anulación en Shopify termina la venta; el
 * rechazo en la puerta sigue en gestión, como el de Aliclik (§8.2, §11).
 */
const GF_REJECTED_REASON = "rechazado";

/**
 * Custodia que el motorizado recibió escaneando su caja (modo `exigir`): es
 * su «Lo llevo». La del modo `confirmar` pasa al asignar y no prueba nada.
 */
function isRiderReception(event: MacroEventSnapshot): boolean {
  return event.kind === "custody_transferred" && (event.note ?? "").startsWith("Paquete cotejado y recibido");
}

/**
 * Lo último que dijo el motorizado de esta salida (v1.14, MOM §29.13): «Lo
 * llevo», o el reporte de su parada. Se lee de los eventos del pedido, que es
 * donde el gesto único los deja; la señal más reciente manda, y un «No lo
 * llevo» o un retiro de la caja posteriores la anulan (el paquete volvió a la
 * empresa y ya no está bajo custodia externa). Las paradas del cuaderno no
 * traen `shipment_id`: valen para la salida propia vigente.
 */
export function gfRiderSignal(
  events: readonly MacroEventSnapshot[],
  guide: Pick<MacroGuideSnapshot, "id" | "courier" | "created_at">,
): { signal: GfRiderSignal; at: string } | null {
  if (!isOwnCourier(guide.courier)) return null;
  const kinds = new Set(["pickup_checked", "stop_reported", "pickup_declined", "package_removed", "returned_to_office", "custody_transferred"]);
  const replaced = replacedOutputIds(events);
  const mine = events
    .filter((event) => kinds.has(event.kind) && (event.kind !== "custody_transferred" || isRiderReception(event)) && isGuideEvent(event, guide, replaced))
    .sort((a, b) => (a.occurred_at < b.occurred_at ? 1 : a.occurred_at > b.occurred_at ? -1 : 0));
  // Un reporte deshecho (`stop_reported` con estado «pendiente») anula los
  // reportes anteriores: manda lo que hubo antes de ellos («Lo llevo»).
  let undone = false;
  let latest: MacroEventSnapshot | null = null;
  for (const event of mine) {
    if (event.kind === "stop_reported") {
      if (String(event.payload?.status ?? "") === "pendiente") { undone = true; continue; }
      if (undone) continue;
    }
    latest = event;
    break;
  }
  if (!latest) return null;
  if (latest.kind === "pickup_checked" || isRiderReception(latest)) return { signal: "lo_lleva", at: latest.occurred_at };
  if (latest.kind !== "stop_reported") return null;
  const status = String(latest.payload?.status ?? "");
  if (status === "entregado") return { signal: "entregado", at: latest.occurred_at };
  if (status !== "no_entregado") return null;
  return { signal: "postergado", at: latest.occurred_at };
}

/**
 * ¿El hecho es de esta salida? Los que la nombran, y las paradas del cuaderno
 * (sin salida), que valen para la salida propia vigente — salvo si son
 * anteriores a que la salida naciera (v1.26): el «No entregado» de la caja
 * reemplazada no es de la salida nueva. Y nunca para la caja reemplazada
 * (`replaced`): su parada lleva su salida, y una sin salida es de la nueva —si
 * no, un punto a mano entregado la daba por entregada y el pedido se cerraba
 * con ella todavía en manos del motorizado—.
 */
function isGuideEvent(event: MacroEventSnapshot, guide: Pick<MacroGuideSnapshot, "id" | "created_at">, replaced: ReadonlySet<string>): boolean {
  if (event.shipment_id) return event.shipment_id === guide.id;
  if (event.kind !== "stop_reported") return false;
  if (replaced.has(guide.id)) return false;
  return !guide.created_at || event.occurred_at >= guide.created_at;
}

/** Hora del último reporte de la salida si fue «Rechazó el pedido» (y no se deshizo). */
function gfRejectedAt(events: readonly MacroEventSnapshot[], guide: MacroGuideSnapshot): string | null {
  const replaced = replacedOutputIds(events);
  let last: MacroEventSnapshot | null = null;
  for (const event of events) {
    if (event.kind !== "stop_reported") continue;
    if (!isGuideEvent(event, guide, replaced)) continue;
    if (!last || event.occurred_at > last.occurred_at) last = event;
  }
  if (!last || String(last.payload?.status ?? "") !== "no_entregado") return null;
  return String(last.payload?.outcome_reason ?? "") === GF_REJECTED_REASON ? last.occurred_at : null;
}

/** Hora del último «No entregado» reprogramable de la salida, si nada la ha vuelto a mover después. */
function gfAwaitingRetry(events: readonly MacroEventSnapshot[], guide: MacroGuideSnapshot): string | null {
  const moves = new Set(["dispatch_route_assigned", "pickup_checked", "custody_transferred", "delivered"]);
  let failed: MacroEventSnapshot | null = null;
  let moved: string | null = null;
  let undoneAt: string | null = null;
  const replaced = replacedOutputIds(events);
  for (const event of events) {
    if (!isGuideEvent(event, guide, replaced)) continue;
    if (event.kind === "stop_reported") {
      const status = String(event.payload?.status ?? "");
      if (status === "pendiente") { if (!undoneAt || event.occurred_at > undoneAt) undoneAt = event.occurred_at; continue; }
      if (!failed || event.occurred_at > failed.occurred_at) failed = event;
    } else if (moves.has(event.kind)) {
      if (!moved || event.occurred_at > moved) moved = event.occurred_at;
    }
  }
  if (!failed || String(failed.payload?.status ?? "") !== "no_entregado") return null;
  if (undoneAt && undoneAt > failed.occurred_at) return null;
  if (moved && moved > failed.occurred_at) return null;
  return failed.occurred_at;
}

function inCourseSubstage(
  input: ResolveMacroStageInput,
  current: MacroGuideSnapshot,
  operation: OperationKind,
  rider: GfRiderSignal | null = null,
): MacroSubstage {
  if (
    current.custody_state === "retorno" ||
    current.pickup_state === "retorno_iniciado" ||
    isShipmentWorkflowOpen(
      input.events,
      current.id,
      ["return_started", "return_requested"],
      ["returned", "return_received"],
    )
  ) {
    return "en_retorno";
  }
  if (current.pickup_state === "retorno_solicitado") return "retorno_solicitado";
  if (
    ["disponible_para_recojo", "cliente_notificado", "pendiente_de_recojo", "proximo_a_vencer"].includes(
      current.pickup_state ?? "",
    )
  ) {
    return hasPaymentComplete(input.paymentState)
      ? "disponible_para_recojo"
      : "pendiente_pago_diferencia";
  }
  // «Lo llevo» del motorizado propio es «en reparto» (v1.14); Grupo GF nunca
  // escribe `out_for_delivery_at`. Una parada postergada manda sobre él
  // (viene después) y se resuelve antes de llegar aquí.
  if (current.out_for_delivery_at || rider === "lo_lleva") return "en_reparto";
  if (
    current.rescheduled_at ||
    current.attempts > 0 ||
    ["pendiente_de_reprogramacion", "reprogramado", "pendiente_nuevo_courier"].includes(
      input.legacy.operational,
    )
  ) {
    return operation === "lima" ? "por_reprogramar_lima" : "gestion_reproprovincia";
  }
  if (current.pickup_state === "registrado_en_agencia" || current.pickup_state === "en_destino") {
    return "en_destino";
  }
  if (current.dispatched_at || current.delivery_status === "en_ruta") return "en_transito";
  return "recibido_por_courier";
}

function currentGuide(guides: readonly MacroGuideSnapshot[], replaced: ReadonlySet<string>): MacroGuideSnapshot | null {
  // La que se trabaja gana a la reemplazada que vuelve con el motorizado (v1.26).
  const working = guides.filter((guide) => isWorkingGuide(guide, replaced));
  const active = guides.filter(isActiveGuide);
  const pool = working.length ? working : active.length ? active : guides;
  let best: MacroGuideSnapshot | null = null;
  for (const guide of pool) {
    if (!best) {
      best = guide;
      continue;
    }
    const a = maxIso(
      guide.out_for_delivery_at,
      guide.dispatched_at,
      guide.rescheduled_at,
      guide.assigned_at,
    );
    const b = maxIso(best.out_for_delivery_at, best.dispatched_at, best.rescheduled_at, best.assigned_at);
    if (a && (!b || a > b)) best = guide;
  }
  return best;
}

/** Resuelve la macroetapa MOM v1 sin leer base de datos ni reloj. */
export function resolveMacroStage(input: ResolveMacroStageInput): ResolvedMacroStage {
  const commercialCancelledAt = legacySaleCancelledAt(input.events);
  if (commercialCancelledAt) input = {
    ...input,
    // Solo hechos efectivos para el cálculo: NO se escribe orders.cancelled_at.
    order: { ...input.order, cancelled_at: input.order.cancelled_at ?? commercialCancelledAt },
    legacy: { general: "anulado", operational: "anulado", since: commercialCancelledAt },
  };
  const operation = classifyOperation(input.order, input.guides);
  const active = input.guides.filter(isActiveGuide);
  const closeReasons = closingReasons(input);
  if (input.events.some((e) => e.kind === "woo_sale_ended_pending_return") &&
    !input.events.some((e) => e.kind === "woo_sale_return_synced")) closeReasons.push("stock_woo_pendiente");
  const reopened = latestEvent(input.events, ["order_reopened"]);
  const finalized = latestEvent(input.events, ["order_finalized"]);
  const explicitFinal = Boolean(
    finalized && (!reopened || finalized.occurred_at > reopened.occurred_at) && !active.length,
  );

  // Las obligaciones críticas ganan incluso sobre un cierre manual anterior.
  if (closeReasons.length) {
    return result(
      "por_cerrar",
      closeReasons[0]!,
      input.legacy.since,
      operation,
      closeReasons,
    );
  }

  if (explicitFinal) {
    return result(
      "finalizado",
      finalResultSubstage(input.legacy, operation),
      finalized?.occurred_at ?? input.legacy.since,
      operation,
    );
  }

  // SWAYP DESDE POR CONFIRMAR (v1.24, MOM §11.11). El pedido salió por Swayp con
  // el botón de la mesa de confirmación, SIN confirmar, y Swayp no entregó: vuelve
  // a Por confirmar para que se le llame otra vez —normalmente para salir por
  // Aliclik—. Va antes que el estado terminal y que Reproprovincia: la Swayp
  // fallida abriría la recuperación (§11) y la mandaría a En curso, o a Por
  // cerrar al anularse, y el owner pidió que vuelva a las llamadas.
  //
  // Deja de mandar en cuanto pasa algo después: otra salida viva o entregada (la
  // guía nueva toma el pedido), la anulación en Shopify (la decide una persona),
  // o una confirmación posterior al envío (pasa a Preparación para generar el
  // rótulo de la salida nueva).
  const swaypCase = input.order.cancelled_at ? null : swaypDesdeConfirmacionCase(input.guides, input.events);
  if (swaypCase && swaypDesdeConfirmacionFailed(swaypCase.guide)) {
    const caseGuide = swaypCase.guide;
    // Una salida nacida DESPUÉS del envío que ya salió de la empresa también
    // toma el pedido, aunque después se anule (16-11-2026, #KP203694: Aliclik
    // la recogió y la anuló con la caja en su poder). Esa anulación después de
    // salir abre la recuperación como cualquier otra; sin esto el pedido volvía
    // a «Por generar rótulo» por la reconfirmación de antes de la guía Aliclik.
    const anotherOutput = input.guides.some(
      (guide) =>
        guide.id !== caseGuide.id &&
        (guide.delivery_status === "entregado" ||
          isActiveGuide(guide) ||
          (Boolean(guide.created_at && guide.created_at > swaypCase.sentAt) && hasExternalCustody(guide))),
    );
    if (!anotherOutput) {
      const inventoryPending = hasReturned(caseGuide) && !inventoryResolvedForGuide(caseGuide, input.events);
      const reconfirmed = latestEvent(
        input.events.filter((event) => event.occurred_at > swaypCase.sentAt),
        ["confirmed"],
      );
      if (reconfirmed && agencyPaymentReady(operation, input.paymentState)) {
        return result(
          "preparacion",
          "por_generar_rotulo",
          reconfirmed.occurred_at,
          operation,
          inventoryPending ? ["devolucion_pendiente_inventario"] : [],
        );
      }
      const motivo = swaypNoEntregoMotivo(caseGuide);
      const reasons: MacroSubstage[] = [
        ...(motivo === "rechazo_en_puerta" ? (["swayp_rechazo_en_puerta"] as const) : []),
        ...(motivo === "falla_swayp" ? (["swayp_falla_propia"] as const) : []),
        ...(inventoryPending ? (["devolucion_pendiente_inventario"] as const) : []),
      ];
      return result(
        "por_confirmar",
        "swayp_no_entrego",
        caseGuide.closed_at ?? caseGuide.returned_at ?? caseGuide.updated_at ?? swaypCase.sentAt,
        operation,
        reasons,
      );
    }
  }

  if (["entregado", "anulado", "devuelto"].includes(input.legacy.general)) {
    // Anulado sin una salida física puede cerrarse automáticamente.
    const everDispatched = input.guides.some(hasExternalCustody);
    if (input.legacy.general === "anulado" && !everDispatched) {
      return result("finalizado", "anulado_cerrado", input.legacy.since, operation);
    }
    const returnedGuides = input.guides.filter(hasReturned);
    const inventoryClosedAt = maxIso(
      ...returnedGuides.map((guide) =>
        latestShipmentEvent(
          input.events,
          guide.id,
          ["inventory_reconciled", "merma_closed"],
        )?.occurred_at,
      ),
    );
    if (
      ["anulado", "devuelto"].includes(input.legacy.general) &&
      returnedGuides.length > 0 &&
      returnedGuides.every((guide) => inventoryResolvedForGuide(guide, input.events)) &&
      inventoryClosedAt
    ) {
      return result(
        "finalizado",
        input.legacy.general === "devuelto" ? "devuelto_cerrado" : "anulado_cerrado",
        inventoryClosedAt,
        operation,
      );
    }
    // La MISMA pregunta que la alerta de `closingReasons`, y por eso la misma
    // función. Tenerla en dos sitios con dos criterios es cómo un pedido acaba
    // sin alerta y sin poder cerrar a la vez: se le apaga el motivo de cobro y
    // cae en `validacion_cierre_pendiente`, que para quien mira la pantalla es
    // el mismo pedido atascado con otro nombre.
    if (
      input.legacy.general === "entregado" &&
      operation === "agencia" &&
      hasCollectionEvidence(input.paymentState, input.order)
    ) {
      return result("finalizado", "recogido_cerrado", input.legacy.since, operation);
    }
    // Pagado completo a la tienda y sin courier que cobre (v1.25, MOM §6.5): la
    // MISMA condición que apaga `pendiente_liquidacion` en `closingReasons`. Si
    // los dos sitios discreparan, el pedido perdería el motivo y caería en
    // `validacion_cierre_pendiente`, atascado igual con otro nombre. Cualquier
    // otro motivo abierto (reembolso, devolución del cliente, reapertura…) ya
    // devolvió Por cerrar arriba.
    if (
      input.legacy.general === "entregado" &&
      operation !== "agencia" &&
      pagadoDirectoSinCourier(input)
    ) {
      return result("finalizado", "entregado_cerrado", input.legacy.since, operation);
    }
    const liquidationClosed = latestEvent(input.events, ["liquidation_closed"]);
    if (input.legacy.general === "entregado" && liquidationClosed) {
      return result(
        "finalizado",
        "entregado_cerrado",
        liquidationClosed.occurred_at,
        operation,
      );
    }
    // Los demás terminales necesitan una señal explícita de cierre de sus
    // dimensiones todavía no integradas (inventario/liquidación).
    return result(
      "por_cerrar",
      "validacion_cierre_pendiente",
      input.legacy.since,
      operation,
      ["validacion_cierre_pendiente"],
    );
  }

  // REPROPROVINCIA. El estado del pedido ya decidió que la recuperación está
  // viva (`pendiente_nuevo_courier`, ver order-status §1.5); aquí solo se honra,
  // y se hace ANTES de mirar la guía vigente: la guía está anulada y su custodia
  // dice «devuelto» o «courier», que las ramas de abajo leerían como En retorno
  // o En reparto — justo lo que no es. Se vuelve a comprobar con la misma regla
  // y no con el operativo a secas, para que un override manual a
  // `pendiente_nuevo_courier` sin guía fallida no fabrique una recuperación.
  //
  // El paquete que vuelve sigue siendo inventario por conciliar: ese motivo
  // CONVIVE con la gestión —se arrastra como razón— en vez de taparla.
  const recovery =
    input.legacy.operational === "pendiente_nuevo_courier" && !input.order.cancelled_at
      ? recoveryActive(
          input.guides,
          input.events,
          input.now ?? new Date().toISOString(),
          input.recoveryWindowDays,
          input.recoveryOperation ?? operation,
        )
      : null;
  if (recovery) {
    const inventoryPending = input.guides
      .filter(hasReturned)
      .some((guide) => !inventoryResolvedForGuide(guide, input.events));
    return result(
      "en_curso",
      operation === "lima" ? "por_reprogramar_lima" : "gestion_reproprovincia",
      recovery.closedAt,
      operation,
      inventoryPending ? ["devolucion_pendiente_inventario"] : [],
    );
  }

  // Rechazado en puerta y recibido como devuelto por la 0189 (antes de la
  // v1.23): la venta NO terminó —solo la anulación en Shopify la termina—, así
  // que se reprograma como cualquier «No entregado», con el inventario de la
  // caja devuelta como razón. Va antes que la custodia porque la salida
  // conserva `dispatched_at`. Desde la 0206 un rechazo vuelve a «por asignar»
  // como los demás motivos y ya no llega aquí.
  // La caja reemplazada (v1.26) no: el pedido ya salió con otra y esa vuelve a stock.
  const replaced = replacedOutputIds(input.events);
  const rejectedBack = input.guides.find((guide) => isOwnCourier(guide.courier) && hasReturned(guide) && !replaced.has(guide.id) && gfRejectedAt(input.events, guide));
  if (rejectedBack) {
    const inventoryPending = !inventoryResolvedForGuide(rejectedBack, input.events);
    return result(
      "en_curso",
      operation === "lima" ? "por_reprogramar_lima" : "gestion_reproprovincia",
      gfRejectedAt(input.events, rejectedBack) ?? rejectedBack.returned_at ?? input.legacy.since,
      operation,
      inventoryPending ? ["devolucion_pendiente_inventario"] : [],
    );
  }

  const current = currentGuide(input.guides, replaced);
  if (current && hasExternalCustody(current)) {
    // v1.14 (MOM §29.13): lo que reporta el motorizado propio mueve la etapa
    // antes del cierre de la ruta. La liquidación sigue siendo el cierre.
    const rider = gfRiderSignal(input.events, current);
    if (rider?.signal === "entregado") {
      return result("por_cerrar", "validacion_cierre_pendiente", rider.at, operation, ["validacion_cierre_pendiente"]);
    }
    if (rider?.signal === "postergado") {
      return result(
        "en_curso",
        operation === "lima" ? "por_reprogramar_lima" : "gestion_reproprovincia",
        rider.at,
        operation,
      );
    }
    const substage = inCourseSubstage(input, current, operation, rider?.signal ?? null);
    return result(
      "en_curso",
      substage,
      rider?.signal === "lo_lleva"
        ? rider.at
        : maxIso(current.out_for_delivery_at, current.dispatched_at, current.assigned_at, input.legacy.since),
      operation,
    );
  }

  // v1.15: un «No entregado» que volvió a la oficina sigue en «Por reprogramar
  // Lima» hasta que vuelva a salir (MOM §9): la parada fallida manda mientras
  // no haya una asignación nueva después de ella.
  // La salida reemplazada (v1.26) no espera reintento: el pedido ya salió con otra.
  const retry = input.guides.find((guide) => isOwnCourier(guide.courier) && isWorkingGuide(guide, replaced) && gfAwaitingRetry(input.events, guide));
  if (retry) {
    return result("en_curso", operation === "lima" ? "por_reprogramar_lima" : "gestion_reproprovincia", gfAwaitingRetry(input.events, retry), operation);
  }

  // PEDIDO ACOMPAÑANTE (MOM §32): viaja en la caja de otro pedido y esa caja
  // todavía no salió de la empresa —si hubiera salido, la rama de custodia de
  // arriba ya habría contestado En curso—. No tiene rótulo que generar ni caja
  // que armar: contestar «Por armar» o «Por despachar» lo metía en las colas
  // del almacén y del despacho como un paquete más, a un clic de una segunda
  // guía. Solo si no tiene salida propia viva; con una, manda esa.
  const ride = input.guides.find((guide) => guide.borrowed && isActiveGuide(guide));
  if (ride && !input.guides.some((guide) => !guide.borrowed && isActiveGuide(guide))) {
    return result(
      "preparacion",
      "en_caja_de_otro_pedido",
      ride.assigned_at ?? input.legacy.since,
      operation,
    );
  }

  const ready = input.guides.find(isReadyAtCompany);
  if (ready) {
    const dispatch = dispatchSubstage(input.events);
    return result(
      "por_despachar",
      dispatch.substage,
      dispatch.since ?? ready.assigned_at ?? input.legacy.since,
      operation,
    );
  }

  const preparationIncident = latestEvent(input.events, ["preparation_incident"]);
  if (preparationIncident || input.guides.some((guide) => guide.preparation_state === "incidencia")) {
    return result(
      "preparacion",
      "incidencia_preparacion",
      preparationIncident?.occurred_at ?? input.legacy.since,
      operation,
    );
  }

  // Lima omite confirmación (§5) y por eso la política vive aquí; la evidencia
  // la responde `hasConfirmationSignal`, que es la única definición.
  const confirmed =
    operation === "lima" ||
    hasConfirmationSignal({
      hasGuide: input.guides.length > 0,
      events: input.events,
      financialStatus: input.order.financial_status,
    });
  const paymentReady = agencyPaymentReady(operation, input.paymentState);

  if (confirmed && paymentReady) {
    const hasLabel =
      input.guides.length > 0 ||
      Boolean(latestEvent(input.events, ["guide_registered", "label_generated"]));
    return result(
      "preparacion",
      hasLabel ? "por_armar" : "por_generar_rotulo",
      input.legacy.since ?? input.order.created_at,
      operation,
    );
  }

  // Se reusa `paymentReady`, la MISMA condición que gatea el paso a Preparación:
  // así el motivo aparece exactamente cuando el abono es lo que está frenando al
  // pedido, ni antes ni después.
  const confirmation = confirmationSubstage(input, paymentReady);
  return result(
    "por_confirmar",
    confirmation.substage,
    confirmation.since,
    operation,
    confirmation.reasons,
  );
}
