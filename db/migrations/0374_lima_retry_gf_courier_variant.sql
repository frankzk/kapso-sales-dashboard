-- ============================================================================
-- 0374_lima_retry_gf_courier_variant.sql — el panel puede guardar «GF Courier →
-- AUTOECOM» (owner, 08-12-2026; MOM §9.5).
--
-- POR QUÉ. El paso nuevo de Reintentos de Lima (#1336) añadió tres variantes,
-- `gfcourier_autoecom:{no_contesta,no_estaba,otro}`, pero el check de la 0306
-- sobre `lima_retry_auto_variants.variant` solo admitía los pasos de entonces.
-- Al elegir Simulación o Activo, el upsert chocaba con el check y el panel
-- decía «No se pudo guardar. Intenta de nuevo.». Sin fila la variante queda
-- Apagado, así que la pasada nunca creó nada por GF Courier.
--
-- Rehace el check con el paso nuevo; los demás quedan igual. No toca datos:
-- todas las filas de hoy cumplen el check viejo, que es más estrecho. Correrla
-- otra vez deja el mismo check.
-- ============================================================================

alter table public.lima_retry_auto_variants
  drop constraint if exists lima_retry_auto_variants_variant_check;

alter table public.lima_retry_auto_variants
  add constraint lima_retry_auto_variants_variant_check check (
    variant ~ '^(alexis_autoecom|urpi_autoecom|gfcourier_autoecom|autoecom_alidriver_3|autoecom_alidriver_2):(no_contesta|no_estaba|otro)$');
