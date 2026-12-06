-- ============================================================================
-- 0363_consolidado_meta_spend.sql — el Consolidado deja de leer la tabla entera
-- de Meta para sumar el gasto por mes. SOLO RENDIMIENTO: ninguna función
-- devuelve algo distinto.
--
-- POR QUÉ. El owner, 02-12-2026: «me ha demorado en cargar leads y
-- consolidado». `meta_spend_by_month` (LTV : CPA del Consolidado) sumaba
-- `spend` por mes recorriendo `meta_ad_insights_daily` entera: 158 MB, porque
-- cada fila guarda las acciones de Meta en jsonb. Era la consulta más lenta del
-- Consolidado (2,8 s de media, 7,8 s de máximo) y la que más leía de disco
-- (22 GB en 18 días), sacando de memoria lo que Leads y el Master necesitan.
--
--   1. `meta_ad_insights_store_date_spend_idx`: (tienda, fecha) con el gasto y
--      la moneda dentro del índice. La suma sale del índice sin tocar la tabla
--      (medido: 20.300 bloques → 7.250, y bajará cuando el vacuum marque las
--      páginas como visibles).
--   2. `meta_ad_performance` (la tabla de anuncios del Consolidado, una por
--      tienda) ordenaba sus ~21.000 filas en disco: 4 GB de archivos temporales
--      en 18 días. Con 16 MB solo para esa función cabe en memoria.
--
-- Se puede correr dos veces. No borra ni cambia datos.
-- ============================================================================

create index if not exists meta_ad_insights_store_date_spend_idx
  on public.meta_ad_insights_daily (store_id, date) include (spend, currency);

alter function public.meta_ad_performance(uuid, date, date) set work_mem = '16MB';

analyze public.meta_ad_insights_daily;
