-- ============================================================================
-- 0376_lima_retry_pedido_caido_variant.sql — «Se cayó el pedido» se enciende
-- aparte en «GF Courier → AUTOECOM» (owner, 08-12-2026; MOM §9.5).
--
-- POR QUÉ. El owner: «como para desglosar y medir cada motivo independiente
-- para activar la automatizacion sobre los motivos que realmente funcionan».
-- GF Courier reporta «se cayó el pedido» (`INCIDENT:ORDER_DROPPED`, la visita
-- fallida sin motivo) casi tanto como «no contesta» (120 contra 165 en Lima,
-- del 15-11 al 30-11), y hasta hoy contaba como «otro». Ahora es su propio
-- motivo, `pedido_caido`, y solo el paso de GF Courier lo tiene: una variante
-- nueva, `gfcourier_autoecom:pedido_caido`, que nace apagada.
--
-- Rehace el check de `lima_retry_auto_variants.variant` (0375) con esa
-- variante y deja las demás. No toca datos; correrla otra vez deja el mismo
-- check.
-- ============================================================================

alter table public.lima_retry_auto_variants
  drop constraint if exists lima_retry_auto_variants_variant_check;

alter table public.lima_retry_auto_variants
  add constraint lima_retry_auto_variants_variant_check check (
    variant ~ '^((alexis_autoecom|urpi_autoecom|gfcourier_autoecom|autoecom_alidriver_3|autoecom_alidriver_2|autoecom_gfcourier):(no_contesta|no_estaba|otro)|gfcourier_autoecom:pedido_caido)$');
