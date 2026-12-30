/**
 * El único cron que corre todos los minutos (MOM §17.9, owner 30-12-2026): no
 * puede tener un minuto propio. Sin tandas abiertas es una consulta con índice y
 * termina; con ellas, el trabajo es de red (Drive y Meta), no de la base. Los
 * demás barridos siguen sin compartir minuto entre ellos.
 */
export const EVERY_MINUTE_CRON = "/api/cron/meta-publish-step";
