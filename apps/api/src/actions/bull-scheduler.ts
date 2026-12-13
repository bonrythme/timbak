import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { QUEUE_NAME, type ActionJob, type ActionScheduler } from "./scheduler.js";

/**
 * Connexion Redis (doc BullMQ « Going to production », consultée le 2026-12-13) : côté file (API), échec rapide
 * si Redis ne répond pas (`enableOfflineQueue: false`) ; côté worker, attente sans limite (`maxRetriesPerRequest: null`).
 */
export function redisConnection(url: string, role: "queue" | "worker"): Redis {
  return role === "queue"
    ? new Redis(url, { enableOfflineQueue: false, maxRetriesPerRequest: 1, connectTimeout: 1500 })
    : new Redis(url, { maxRetriesPerRequest: null });
}

/** Options de chaque réveil : une seule tentative (au plus un envoi), retiré une fois traité. */
export const JOB_OPTIONS = { attempts: 1, removeOnComplete: true, removeOnFail: true } as const;

/** Au-delà, l'ajout est considéré comme échoué (doc BullMQ : `add` peut attendre Redis indéfiniment). */
export const SCHEDULE_TIMEOUT_MS = 1500;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("file injoignable")), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export function createBullScheduler(redisUrl: string): ActionScheduler {
  const connection = redisConnection(redisUrl, "queue");
  // Les erreurs de connexion sont remontées par chaque appel ; on évite seulement le bruit « Unhandled error event ».
  connection.on("error", () => {});
  const queue = new Queue<ActionJob>(QUEUE_NAME, { connection });
  queue.on("error", () => {});
  return {
    async schedule(job, delayMs) {
      // Seulement des identifiants dans Redis : ni adresse ni texte.
      // Si l'ajout aboutit malgré tout après le délai, la transaction de validation a été annulée entre-temps :
      // au réveil, le worker ne trouvera pas cette validation en base et ne fera rien.
      const added = queue.add("execute", { orgId: job.orgId, actionId: job.actionId, approvalId: job.approvalId }, { ...JOB_OPTIONS, jobId: job.approvalId, delay: delayMs });
      added.catch(() => {});
      await withTimeout(added, SCHEDULE_TIMEOUT_MS);
    },
    async unschedule(approvalId) {
      await withTimeout(queue.remove(approvalId), SCHEDULE_TIMEOUT_MS);
    },
    async close() {
      await withTimeout(queue.close(), SCHEDULE_TIMEOUT_MS).catch(() => {});
      connection.disconnect();
    },
  };
}
