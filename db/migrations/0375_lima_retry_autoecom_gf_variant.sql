-- ============================================================================
-- 0375_lima_retry_autoecom_gf_variant.sql — «AUTOECOM → GF Courier (cadena de
-- dos)» en Reintentos de Lima (owner, 08-12-2026; MOM §9.5).
--
-- POR QUÉ. Si AUTOECOM fue el primer intento y falló, el segundo y último sale
-- por GF Courier y ya no por ALIDRIVER: en Lima, ALIDRIVER entregó 8 de 102
-- guías desde noviembre. El paso nuevo, `autoecom_gfcourier`, tiene sus tres
-- variantes (`:no_contesta`, `:no_estaba`, `:otro`) y el check de
-- `lima_retry_auto_variants.variant` (0306, rehecho en la 0374) tiene que
-- admitirlas para que el panel las guarde.
--
-- Rehace el check con el paso nuevo y deja los demás. `autoecom_alidriver_2`
-- sigue admitido: sus renglones viejos quedan en la base (Kapta ya no los lee).
-- No toca datos y correrla otra vez deja el mismo check.
-- ============================================================================

alter table public.lima_retry_auto_variants
  drop constraint if exists lima_retry_auto_variants_variant_check;

alter table public.lima_retry_auto_variants
  add constraint lima_retry_auto_variants_variant_check check (
    variant ~ '^(alexis_autoecom|urpi_autoecom|gfcourier_autoecom|autoecom_alidriver_3|autoecom_alidriver_2|autoecom_gfcourier):(no_contesta|no_estaba|otro)$');
