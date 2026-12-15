import type { Db } from "@timbak/db";
import { DelayedError, Worker, type Job } from "bullmq";
import type { EmailSender } from "../providers/email.js";
import type { DepotLinkConfig } from "../folders/depot-link.js";
import { redisConnection } from "./bull-scheduler.js";
import { processActionJob, runSweep } from "./process-job.js";
import { QUEUE_NAME, type ActionJob, type ActionScheduler } from "./scheduler.js";

export interface WorkerDeps {
  db: Db;
  email: EmailSender;
  redisUrl: string;
  /** Pour replanifier les réveils perdus. */
  scheduler: ActionScheduler;
  /** Filet de sécurité ; 0 = coupé (tests). */
  sweepEveryMs: number;
  now?: () => Date;
  /** Réglage du lien de dépôt (T3.3, ADR-042). */
  depot?: DepotLinkConfig | null;
  log?: (event: string, fields?: Record<string, string | number>) => void;
}

/**
 * Worker des actions validées (T1.2, ADR-022). Ne journalise que des identifiants et des codes, jamais un contenu.
 * Un réveil arrivé trop tôt est repoussé à l'heure prévue (doc BullMQ « moveToDelayed » + `DelayedError`).
 */
export function startActionWorker(deps: WorkerDeps): { close(): Promise<void> } {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const connection = redisConnection(deps.redisUrl, "worker");
  connection.on("error", () => log("redis_error"));

  const worker = new Worker<ActionJob>(
    QUEUE_NAME,
    async (job: Job<ActionJob>, token?: string) => {
      const result = await processActionJob({ db: deps.db, email: deps.email, now, depot: deps.depot ?? null }, job.data);
      if (typeof result === "object") {
        await job.moveToDelayed(result.retryAt.getTime(), token);
        throw new DelayedError();
      }
      log("action_traitee", { actionId: job.data.actionId, result });
    },
    { connection, concurrency: 5 },
  );
  worker.on("failed", (job) => log("action_en_erreur", { actionId: job?.data.actionId ?? "?" }));
  worker.on("error", () => log("worker_error"));

  let sweeping = false;
  const timer =
    deps.sweepEveryMs > 0
      ? setInterval(() => {
          if (sweeping) return;
          sweeping = true;
          runSweep({ db: deps.db, scheduler: deps.scheduler, now })
            .then((r) => {
              if (r.rescheduled || r.markedUncertain) log("filet", { rescheduled: r.rescheduled, markedUncertain: r.markedUncertain });
            })
            .catch(() => log("filet_en_erreur"))
            .finally(() => {
              sweeping = false;
            });
        }, deps.sweepEveryMs)
      : undefined;

  return {
    async close() {
      if (timer) clearInterval(timer);
      await worker.close();
      connection.disconnect();
    },
  };
}
