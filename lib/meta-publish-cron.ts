// El avance en segundo plano de «Publicar videos» (MOM §17.9): cada minuto toma
// las tandas abiertas que ya no tienen que esperar y las hace avanzar, aunque
// nadie tenga la pantalla abierta. Lo llama `/api/cron/meta-publish-step`.
//
// Convive con la pantalla y con el turno anterior del cron: cada archivo lo toma
// uno solo (`locked_until`) y cada creación pide turno en la cuenta
// (lib/meta-pacing.ts). Aquí solo se decide a quién le toca y cuánto tiempo.
//
// Todo lo de afuera entra por `PublishCronDeps`: se prueba sin red.

import type { PublishStepResult } from "@/lib/meta-publish-job";

export interface PublishCronJob {
  id: string;
  storeId: string;
  accountId: string;
}

export interface PublishCronDeps {
  /** Las tandas `pending` o `running` cuyo `next_retry_at` ya pasó, de la más vieja a la más nueva. */
  activeJobs(nowIso: string): Promise<PublishCronJob[]>;
  /** El paso de una tanda en esa cuenta. null: la tienda no tiene token de Meta. */
  stepper(storeId: string, accountId: string): Promise<((jobId: string, budgetMs: number) => Promise<PublishStepResult>) | null>;
  /** Sin token no hay con qué avanzar: la tanda anota la espera y el porqué. */
  park(jobId: string, until: string, reason: string): Promise<void>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface PublishCronResult {
  /** Tandas que estaban listas para avanzar. */
  active: number;
  accounts: number;
  steps: number;
  /** Tandas de tiendas sin token. */
  parked: number;
  /** Pasos que se cayeron; los retoma el siguiente turno. */
  failed: number;
}

/** Cuánto trabaja cada turno: el siguiente empieza al minuto. */
export const PUBLISH_CRON_BUDGET_MS = 50_000;
/** Cuentas a la vez, y archivos a la vez en cada una (los mismos que la pantalla). */
export const PUBLISH_CRON_ACCOUNTS = 4;
export const PUBLISH_CRON_WORKERS = 3;
const STEP_MS = 25_000;
/** Con menos que esto ya no se empieza otro paso. */
const MIN_STEP_MS = 9_000;
/** Lo que se espera sin saber hasta cuándo: lo tiene otro proceso, o Meta procesa un video. */
const SHORT_WAIT_MS = 5_000;

export async function runPublishCron(deps: PublishCronDeps, budgetMs = PUBLISH_CRON_BUDGET_MS): Promise<PublishCronResult> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + budgetMs;
  const jobs = await deps.activeJobs(new Date(now()).toISOString());
  const result: PublishCronResult = { active: jobs.length, accounts: 0, steps: 0, parked: 0, failed: 0 };
  if (!jobs.length) return result;

  // El límite de Meta es por cuenta: cada una lleva su propia fila de tandas.
  const queues = new Map<string, PublishCronJob[]>();
  for (const job of jobs) queues.set(`${job.storeId}:${job.accountId}`, [...(queues.get(`${job.storeId}:${job.accountId}`) ?? []), job]);

  async function runAccount(queue: PublishCronJob[]): Promise<void> {
    const { storeId, accountId } = queue[0]!;
    const step = await deps.stepper(storeId, accountId);
    if (!step) {
      result.parked += queue.length;
      const until = new Date(now() + 15 * 60_000).toISOString();
      for (const job of queue) await deps.park(job.id, until, "La tienda no tiene token de Meta. Pégalo en Ajustes › Meta Ads.");
      return;
    }
    /** Cuándo vuelve a tener algo que hacer cada tanda. */
    const ready = new Map(queue.map((job) => [job.id, 0]));

    async function worker(): Promise<void> {
      while (now() < deadline - MIN_STEP_MS) {
        const next = queue.find((job) => (ready.get(job.id) ?? Infinity) <= now());
        if (!next) {
          const soonest = Math.min(...ready.values());
          if (!Number.isFinite(soonest) || soonest >= deadline - MIN_STEP_MS) return;
          await sleep(Math.max(250, soonest - now()));
          continue;
        }
        result.steps++;
        let done: PublishStepResult;
        try {
          done = await step!(next.id, Math.min(STEP_MS, deadline - now()));
        } catch (e) {
          result.failed++;
          ready.set(next.id, Infinity);
          console.warn(`[meta-publish-step] tanda ${next.id}: ${e instanceof Error ? e.message : "error"}`);
          continue;
        }
        if (done.next === "stop") ready.delete(next.id);
        else if (done.next === "wait") ready.set(next.id, Math.max(done.until ?? now() + SHORT_WAIT_MS, now() + 1_000));
        // Avanzó y queda trabajo: la espera que anotó otro paso ya no vale.
        else if (ready.has(next.id)) ready.set(next.id, 0);
        if (!ready.size) return;
      }
    }
    await Promise.all(Array.from({ length: PUBLISH_CRON_WORKERS }, worker));
  }

  const pending = [...queues.values()];
  result.accounts = pending.length;
  async function lane(): Promise<void> {
    for (let queue = pending.shift(); queue; queue = pending.shift()) {
      if (now() >= deadline - MIN_STEP_MS) return;
      await runAccount(queue);
    }
  }
  await Promise.all(Array.from({ length: Math.min(PUBLISH_CRON_ACCOUNTS, pending.length) }, lane));
  return result;
}
