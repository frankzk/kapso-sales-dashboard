-- ============================================================================
-- 0360_order_master_web_advance.sql — el adelanto pagado en la web, en la fila
-- del Master (MOM §38.19, pedido del owner 30-11-2026).
--
-- POR QUÉ. Desde el 28-11-2026 quien no tiene contra entrega puede pagar en la
-- web S/ 30 con Flow y el resto antes de recoger en la agencia (cod-core 0.10.62).
-- El primero llegó el 29-11 (#KP209902) y entró bien: comprobante `adelanto`
-- validado por la pasarela, «Diferencia pendiente». Pero en la tabla del Master
-- no se distinguía de un adelanto por Yape. El owner: «así como pones la
-- etiqueta de pagado por web al costado del código del pedido, le pongas
-- “brindó adelanto”… solo para cuando viene de la web con Flow».
--
-- QUÉ ES. `web_advance_amount`: el monto del adelanto que el pedido trae pagado
-- desde la web (la meta `kapta_adelanto_web` de WooCommerce, que
-- `wooWebAdvance` lee de `orders.raw.note_attributes`); null si no lo trae. Lo
-- escribe el recálculo (lib/order-master.ts). La tabla lo lee junto a los hechos
-- de cobro y pinta la chapa «Adelanto por web» al lado del código.
--
-- Nullable y sin valor por defecto: agregarla no reescribe la tabla.

alter table order_master add column if not exists web_advance_amount numeric(10, 2);

comment on column order_master.web_advance_amount is
  'Adelanto pagado en la web con Flow (meta kapta_adelanto_web de WooCommerce, MOM §38.19). Null si el pedido no lo trae. Lo escribe el recálculo.';

-- Relleno de lo existente: solo los pedidos desde el 28-11-2026 pueden traerlo.
-- Re-aplicarla no cambia nada: solo escribe la fila cuyo monto es distinto.
update order_master om
   set web_advance_amount = a.amount
  from (
    select o.id,
           round(replace(btrim(attr->>'value'), ',', '.')::numeric, 2) as amount
      from orders o
     cross join lateral jsonb_array_elements(
             case when jsonb_typeof(o.raw->'note_attributes') = 'array' then o.raw->'note_attributes' else '[]'::jsonb end
           ) attr
     where o.created_at >= '2026-11-28'
       and lower(btrim(attr->>'name')) = 'kapta_adelanto_web'
       and btrim(attr->>'value') ~ '^[0-9]+([.,][0-9]+)?$'
  ) a
 where om.order_id = a.id
   and a.amount > 0
   and om.web_advance_amount is distinct from a.amount;
