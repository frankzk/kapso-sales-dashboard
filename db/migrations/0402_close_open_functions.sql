-- ============================================================================
-- 0402_close_open_functions.sql — Tres funciones dejan de estar abiertas
-- (owner, 01-01-2027: «Prepara los cuatro arreglos»).
--
-- POR QUÉ. Estas tres corren con los permisos de su dueño (`security definer`),
-- o sea, saltándose quién puede ver qué tienda, y cualquiera con la clave
-- pública de la web las podía llamar sin entrar a Kapta:
--   · `read_lead_experiment` y `read_lead_coverage`: el resultado de los
--     experimentos de leads (cantidades y ventas, sin datos de clientas).
--   · `backfill_order_sales`: anota a qué asesora se le atribuye una venta que
--     todavía no tiene dueña. Escribe; no cambia las que ya la tienen.
-- La 0144 y la 0150 daban permiso sin quitar el que Postgres da a todos, y la
-- 0132 lo quitaba a `public` pero no a `anon` ni a `authenticated`, que en
-- Supabase lo reciben aparte.
--
-- QUÉ HACE. Las deja solo para el servidor. Kapta no llama a ninguna: se corren
-- a mano desde el editor de SQL, que sigue pudiendo. No cambia datos ni lo que
-- las funciones hacen. Se puede correr otra vez.
-- ============================================================================

revoke all on function public.read_lead_experiment(text, integer) from public, anon, authenticated;
grant execute on function public.read_lead_experiment(text, integer) to service_role;

revoke all on function public.read_lead_coverage(text, integer) from public, anon, authenticated;
grant execute on function public.read_lead_coverage(text, integer) to service_role;

revoke all on function public.backfill_order_sales() from public, anon, authenticated;
grant execute on function public.backfill_order_sales() to service_role;
