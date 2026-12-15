import type { Db } from "@timbak/db";
import { Queue, Worker } from "bullmq";
import { JOB_OPTIONS, redisConnection, SCHEDULE_TIMEOUT_MS } from "../actions/bull-scheduler.js";
import type { DocumentReader } from "../providers/document-reader.js";
import type { Llm } from "../providers/llm.js";
import { runFileCheck, runFolderCheckSweep } from "./check-job.js";
import type { FolderEnqueue } from "./jobs.js";

/*
 * File « dossiers » (T3.3 étape 2, ADR-042), copie de la file « terrain » (ADR-040) : le runtime appelle seulement
 * `check-job.ts` ; essais et délais en base, `attempts: 1`, identifiant de job = fichier + délai (jamais deux fois en
 * attente pour le même essai). Rattrapage toutes les 5 minutes.
 */
export const FOLDERS_QUEUE = "dossiers";
type Log = (event: string, fields?: Record<string, string | number>) => void;
type FolderJobData = { kind: "avis"; orgId: string; fileId: string } | { kind: "rattrapage" };

function withTimeout<T>(p: Promise<T>, ms = SCHEDULE_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("file injoignable")), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export function createBullFolderEnqueue(redisUrl: string): { enqueue: FolderEnqueue; queue: Queue<FolderJobData>; close(): Promise<void> } {
  const connection = redisConnection(redisUrl, "queue");
  connection.on("error", () => {});
  const queue = new Queue<FolderJobData>(FOLDERS_QUEUE, { connection });
  queue.on("error", () => {});
  return {
    queue,
    enqueue: async (job, delayMs = 0) => {
      const added = queue.add("avis", { kind: "avis", orgId: job.orgId, fileId: job.fileId }, { ...JOB_OPTIONS, jobId: `avis-${job.fileId}-${delayMs}`, delay: delayMs });
      added.catch(() => {});
      await withTimeout(added);
    },
    async close() {
      await withTimeout(queue.close()).catch(() => {});
      connection.disconnect();
    },
  };
}

export async function startFolderWorker(deps: { db: Db; redisUrl: string; llm: Llm | null; reader: DocumentReader | null; now?: () => Date; log?: Log; concurrency?: number }): Promise<{ close(): Promise<void> }> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const q = createBullFolderEnqueue(deps.redisUrl);
  await q.queue.upsertJobScheduler("dossiers-rattrapage", { pattern: "*/5 * * * *" }, { name: "rattrapage", data: { kind: "rattrapage" }, opts: { removeOnComplete: true, removeOnFail: true } });
  const base = { db: deps.db, now, llm: deps.llm, reader: deps.reader, enqueue: q.enqueue, log };
  const connection = redisConnection(deps.redisUrl, "worker");
  connection.on("error", () => log("redis_error"));
  const worker = new Worker<FolderJobData>(
    FOLDERS_QUEUE,
    async (job) => {
      // Aucune exception vers la file : un essai raté est déjà compté en base, le rattrapage reprend le reste.
      try {
        const d = job.data;
        if (d.kind === "avis") log("dossiers_avis", { fileId: d.fileId, issue: await runFileCheck(base, d) });
        else {
          const r = await runFolderCheckSweep(base);
          if (r.queued) log("dossiers_rattrapage", r);
        }
      } catch (e) {
        log("dossiers_erreur", { kind: job.data.kind, error: e instanceof Error ? e.name : "inconnue" });
      }
    },
    { connection, concurrency: deps.concurrency ?? 2 },
  );
  worker.on("error", () => log("worker_error"));
  return {
    async close() {
      await worker.close();
      await q.close();
      connection.disconnect();
    },
  };
}
