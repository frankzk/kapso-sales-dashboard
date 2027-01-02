-- ============================================================================
-- 0401_orders_phone_tail_idx.sql — El historial de la clienta por su celular,
-- sin recorrer todos los pedidos (owner, 01-01-2027: «Prepara los cuatro
-- arreglos»; MOM §11).
-- SOLO RENDIMIENTO: `swayp_auto_snapshot` no se toca y responde lo mismo.
--
-- POR QUÉ. Para decidir si un pedido pasa solo de Aliclik a Swayp, la función
-- junta los otros pedidos de la misma clienta. Los busca por los últimos 9
-- dígitos del celular, que no tenían índice: limpiaba y comparaba el celular de
-- los ~53.600 pedidos por cada guía que miraba.
--
-- QUÉ HACE. Un índice con esa misma cuenta: la expresión está escrita igual que
-- en la función, que es lo que Postgres exige para usarlo. Medido en una base de
-- prueba de 53.600 pedidos: de 112 ms a 0,14 ms por guía, y 1,5 MB.
--
-- Solo agrega. Se puede correr otra vez. Mientras se crea (menos de un segundo)
-- los pedidos no se pueden escribir; si tuviera que esperar a otra transacción,
-- que falle en limpio en vez de encolar escrituras.
-- ============================================================================

set lock_timeout = '5s';
create index if not exists orders_phone_tail_idx
  on public.orders (right(regexp_replace(customer_phone,'[^0-9]','','g'),9));
reset lock_timeout;

-- Un índice sobre una cuenta no sirve de nada hasta que la tabla se analiza.
analyze public.orders;

comment on index public.orders_phone_tail_idx is
  'Otros pedidos de la misma clienta por los últimos 9 dígitos del celular (swayp_auto_snapshot, 0401).';
