/**
 * Réveils différés des actions validées (T1.2, ADR-022). La file ne fait foi de rien : au réveil, le worker
 * relit la base. Une tâche ne porte que des identifiants, jamais d'adresse ni de texte.
 */
export interface ActionJob {
  orgId: string;
  actionId: string;
  approvalId: string;
}

export interface ActionScheduler {
  /** Ajoute le réveil (`jobId = approvalId`) ; rejette vite si la file est injoignable. */
  schedule(job: ActionJob, delayMs: number): Promise<void>;
  /** Retire le réveil « au mieux » (l'annulation est déjà garantie par la base). */
  unschedule(approvalId: string): Promise<void>;
  close(): Promise<void>;
}

export const QUEUE_NAME = "pending-actions";

/** Tests : file en mémoire. */
export function createMemoryScheduler(): ActionScheduler & { jobs: Map<string, { job: ActionJob; delayMs: number }>; failNext(): void } {
  const jobs = new Map<string, { job: ActionJob; delayMs: number }>();
  let fail = false;
  return {
    jobs,
    failNext() {
      fail = true;
    },
    async schedule(job, delayMs) {
      if (fail) {
        fail = false;
        throw new Error("file indisponible (simulé)");
      }
      if (!jobs.has(job.approvalId)) jobs.set(job.approvalId, { job, delayMs });
    },
    async unschedule(approvalId) {
      jobs.delete(approvalId);
    },
    async close() {},
  };
}
