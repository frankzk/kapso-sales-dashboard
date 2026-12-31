-- ============================================================================
-- 0399_lead_search.sql — El buscador de Leads usa sus índices (owner,
-- 31-12-2026: «Prepara las 1 a 4»; MOM §16, docs/plan/rendimiento-carga.md).
--
-- POR QUÉ. La 0208 creó un índice para buscar por nombre, por celular y por
-- usuario, y no se usaba ninguno. La búsqueda pasa por la política de `leads`, y
-- con ella Postgres no puede aplicar `ilike` antes de saber si la fila se puede
-- ver: recorría los 169,000 leads en cada búsqueda. Es lo mismo que la 0204
-- arregló en el buscador del Master (`order_master_search`).
--
-- QUIÉN VE QUÉ, IGUAL QUE ANTES. La función corre con permiso propio, así que el
-- alcance se impone aquí: solo las tiendas que quien llama puede ver
-- (`auth_store_ids()`, la misma regla de `leads_select`), cruzadas con las que
-- pide. Sin sesión no hay tiendas y no devuelve nada. Quién atiende cada lead lo
-- sigue filtrando el servidor después, como siempre.
--
-- QUÉ BUSCA, IGUAL QUE ANTES. Cada texto se busca literal dentro de su columna
-- (`%`, `_` y `\` se escapan) y trae los 40 más recientes. Un lead puede salir
-- por dos columnas: quien llama lo junta. Con menos de tres letras no hay índice
-- que sirva y se recorre la tabla, como hoy.
--
-- `execute`: cada búsqueda se planea con su texto. Con un plan guardado para
-- cualquier texto, Postgres podría volver a recorrer la tabla.
--
-- Solo agrega la función. Se puede correr otra vez. Se aplica a mano ANTES del
-- código; sin ella el buscador sigue por el camino de antes.
-- ============================================================================

create or replace function public.lead_search(
  p_store_ids uuid[],
  p_name      text,
  p_phone     text default null,
  p_username  text default null,
  p_bsuid     text default null
)
returns setof public.leads
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_stores  uuid[] := array(select s from public.auth_store_ids() as s where s = any(p_store_ids));
  v_columns constant text[] := array['name', 'phone', 'username', 'bsuid'];
  v_terms   text[] := array[p_name, p_phone, p_username, p_bsuid];
  v_term    text;
begin
  if cardinality(v_stores) = 0 then
    return;
  end if;
  for i in 1 .. 4 loop
    v_term := btrim(coalesce(v_terms[i], ''));
    continue when length(v_term) < 2;
    return query execute format(
      'select l.* from public.leads l where l.store_id = any($1) and l.%I ilike $2 order by l.last_interaction_at desc limit 40',
      v_columns[i]
    ) using v_stores, '%' || replace(replace(replace(v_term, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end loop;
end
$$;

revoke all on function public.lead_search(uuid[], text, text, text, text) from public, anon;
grant execute on function public.lead_search(uuid[], text, text, text, text) to authenticated;

comment on function public.lead_search(uuid[], text, text, text, text) is
  'Buscador de Leads (nombre, celular, usuario, BSUID) con los índices de la 0208, acotado a las tiendas de quien llama.';
