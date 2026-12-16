import type { Db } from "@timbak/db";
import { Queue, Worker } from "bullmq";
import { JOB_OPTIONS, redisConnection, SCHEDULE_TIMEOUT_MS } from "../actions/bull-scheduler.js";
import type { Llm } from "../providers/llm.js";
import type { RequestEnqueue } from "./jobs.js";
import { runRequestPurge } from "./purge-job.js";
import { catchUpRequests, runRequestReading } from "./read-job.js";

/*
 * File « demandes » (T4.1 étape 2, ADR-045), copie de la file « dossiers » (ADR-042) : le runtime appelle seulement
 * `read-job.ts` ; essais, délais et verrou en base, `attempts: 1`, identifiant de job = demande + genre (jamais deux
 * fois en attente pour la même lecture). Rattrapage toutes les 5 minutes ; effacements chaque nuit à 03:15 (Paris).
 */
export const REQUESTS_QUEUE = "demandes";
type Log = (event: string, fields?: Record<string, string | number>) => void;
type RequestJobData = { kind: "lecture"; orgId: string; requestId: string; manual: boolean } | { kind: "rattrapage" } | { kind: "purge" };

function withTimeout<T>(p: Promise<T>, ms = SCHEDULE_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("file injoignable")), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export function createBullRequestEnqueue(redisUrl: string): { enqueue: RequestEnqueue; queue: Queue<RequestJobData>; close(): Promise<void> } {
  const connection = redisConnection(redisUrl, "queue");
  connection.on("error", () => {});
  const queue = new Queue<RequestJobData>(REQUESTS_QUEUE, { connection });
  queue.on("error", () => {});
  return {
    queue,
    enqueue: async (job) => {
      const manual = job.manual === true;
      const added = queue.add("lecture", { kind: "lecture", orgId: job.orgId, requestId: job.requestId, manual }, { ...JOB_OPTIONS, jobId: `lecture-${job.requestId}-${manual ? "clic" : "auto"}` });
      added.catch(() => {});
      await withTimeout(added);
    },
    async close() {
      await withTimeout(queue.close()).catch(() => {});
      connection.disconnect();
    },
  };
}

export async function startRequestWorker(deps: { db: Db; redisUrl: string; llm: Llm | null; now?: () => Date; log?: Log; concurrency?: number }): Promise<{ close(): Promise<void> }> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const q = createBullRequestEnqueue(deps.redisUrl);
  await q.queue.upsertJobScheduler("demandes-rattrapage", { pattern: "*/5 * * * *" }, { name: "rattrapage", data: { kind: "rattrapage" }, opts: { removeOnComplete: true, removeOnFail: true } });
  await q.queue.upsertJobScheduler("demandes-purge", { pattern: "15 3 * * *", tz: "Europe/Paris" }, { name: "purge", data: { kind: "purge" }, opts: { removeOnComplete: true, removeOnFail: true } });
  const base = { db: deps.db, now, llm: deps.llm, log };
  const connection = redisConnection(deps.redisUrl, "worker");
  connection.on("error", () => log("redis_error"));
  const worker = new Worker<RequestJobData>(
    REQUESTS_QUEUE,
    async (job) => {
      // Aucune exception vers la file : un essai raté est déjà compté en base, le rattrapage reprend le reste.
      try {
        const d = job.data;
        if (d.kind === "lecture") log("demandes_lecture", { requestId: d.requestId, issue: await runRequestReading(base, d) });
        else if (d.kind === "purge") log("demandes_purge", await runRequestPurge(base));
        else {
          const r = await catchUpRequests({ ...base, enqueue: q.enqueue });
          if (r.queued) log("demandes_rattrapage", r);
        }
      } catch (e) {
        log("demandes_erreur", { kind: job.data.kind, error: e instanceof Error ? e.name : "inconnue" });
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
