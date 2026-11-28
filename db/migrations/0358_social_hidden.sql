-- ============================================================================
-- 0358_social_hidden.sql — ocultar comentarios negativos en Leads → Redes
-- (owner, 28-11-2026: «¿también puedes ocultar comentarios negativos en los
-- posts?», opción B: automático; MOM §25.4 fase 5).
--
-- La IA clasifica cada comentario principal; los insultos y el spam se ocultan
-- en la red (Zernio, `POST /v1/inbox/comments/{postId}/{commentId}/hide`): solo
-- los ven quien los escribió y los administradores de la página. Las quejas
-- nunca se ocultan. Una asesora puede ocultar o mostrar a mano.
--
--   * hidden_at: cuándo se ocultó (null = visible).
--   * hidden_reason: «insulto», «spam» o «a_mano».
--   * hidden_by: la asesora que lo ocultó a mano (null = la IA).
--   * hide_error: lo que respondió la red si no se pudo ocultar.
--
-- Columnas nuevas y nulas: no cambia datos. Correrla otra vez no cambia nada.
-- ============================================================================

alter table social_threads add column if not exists hidden_at     timestamptz;
alter table social_threads add column if not exists hidden_reason text;
alter table social_threads add column if not exists hidden_by     uuid references auth.users(id) on delete set null;
alter table social_threads add column if not exists hide_error    text;
