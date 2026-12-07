-- ============================================================================
-- 0371_social_reply_moderation.sql — ocultar quejas, copias y respuestas en
-- Leads → Redes (owner, 07-12-2026; MOM §25.4 fase 5).
--
-- POR QUÉ. En un anuncio de Kenku con 62 comentarios solo 2 estaban ocultos:
-- (1) una persona pegó 34 veces el mismo aviso («me llegó cápsulas negras…
-- estafadores») como RESPUESTA a otros clientes, y las respuestas nunca se
-- revisaban; (2) las quejas («es estafa», «es mentira») no se ocultaban por la
-- regla del 28-11. El owner eligió: las respuestas también se revisan; casi el
-- mismo texto 3 veces o más de la misma persona se oculta todo («repetido»);
-- una queja se oculta y se le escribe solo por privado.
--
--   * social_messages.hidden_at / hidden_reason / hidden_by / hide_error: el
--     comentario (principal o respuesta) oculto en la red. Para el principal
--     se llenan junto con los de social_threads.
--   * social_messages.moderation y social_threads.moderation: cómo lo
--     clasificó la IA («ok», «queja», «insulto», «spam»); null = sin revisar.
--     «Revisar comentarios anteriores» solo pasa por los null.
--   * social_threads.replies_hidden_at: la última vez que se ocultó una
--     respuesta del hilo (el chip «Ocultos» también lo muestra).
--   * Índice para buscar las copias de una persona en su tienda.
--
-- Columnas nuevas y nulas: no cambia datos. Correrla otra vez no cambia nada.
-- ============================================================================

alter table social_messages add column if not exists hidden_at     timestamptz;
alter table social_messages add column if not exists hidden_reason text;
alter table social_messages add column if not exists hidden_by     uuid references auth.users(id) on delete set null;
alter table social_messages add column if not exists hide_error    text;
alter table social_messages add column if not exists moderation    text;

alter table social_threads add column if not exists moderation        text;
alter table social_threads add column if not exists replies_hidden_at timestamptz;

create index if not exists social_messages_author_comments_idx
  on social_messages (store_id, author_id, occurred_at desc)
  where direction = 'in' and channel = 'comment_public' and author_id is not null;
