import type { Db } from "@timbak/db";
import { Queue, Worker } from "bullmq";
import { JOB_OPTIONS, redisConnection, SCHEDULE_TIMEOUT_MS } from "../actions/bull-scheduler.js";
import type { Llm } from "../providers/llm.js";
import type { Transcriber } from "../providers/transcriber.js";
import { runFieldSweep, runRouting, runTranscribe, runVocalPurge, type FieldEnqueue } from "./jobs.js";

/*
 * File « terrain » (T3.2 étape 2, ADR-040). Le runtime ne fait qu'appeler les tâches de `jobs.ts` ; les essais et les
 * délais sont en base, la file ne réessaie jamais d'elle-même (`attempts: 1`). L'identifiant d'un job porte le délai
 * demandé : un même vocal n'est jamais deux fois en attente pour le même essai, et le nouvel essai programmé depuis le
 * job en cours n'est pas confondu avec lui. Planifications (doc BullMQ « Job Schedulers », `upsertJobScheduler`,
 * consultée le 14/12/2026) : rattrapage toutes les 5 minutes, purge chaque jour à 03:00 heure de Paris.
 */
export const FIELD_QUEUE = "terrain";
type Log = (event: string, fields?: Record<string, string | number>) => void;
type FieldJobData = { kind: "transcrire" | "classer"; orgId: string; reportId: string } | { kind: "rattrapage" } | { kind: "purge" };

export const fieldJobId = (kind: "transcrire" | "classer", reportId: string, delayMs: number) => `${kind}-${reportId}-${delayMs}`;

function withTimeout<T>(p: Promise<T>, ms = SCHEDULE_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("file injoignable")), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export function createBullFieldEnqueue(redisUrl: string): FieldEnqueue & { queue: Queue<FieldJobData>; close(): Promise<void> } {
  const connection = redisConnection(redisUrl, "queue");
  connection.on("error", () => {});
  const queue = new Queue<FieldJobData>(FIELD_QUEUE, { connection });
  queue.on("error", () => {});
  const add = async (kind: "transcrire" | "classer", orgId: string, reportId: string, delayMs = 0) => {
    const added = queue.add(kind, { kind, orgId, reportId }, { ...JOB_OPTIONS, jobId: fieldJobId(kind, reportId, delayMs), delay: delayMs });
    added.catch(() => {});
    await withTimeout(added);
  };
  return {
    queue,
    transcribe: (orgId, reportId, delayMs) => add("transcrire", orgId, reportId, delayMs),
    route: (orgId, reportId, delayMs) => add("classer", orgId, reportId, delayMs),
    async close() {
      await withTimeout(queue.close()).catch(() => {});
      connection.disconnect();
    },
  };
}

export async function startFieldWorker(deps: {
  db: Db;
  redisUrl: string;
  transcriber: Transcriber | null;
  llm: Llm | null;
  now?: () => Date;
  log?: Log;
  concurrency?: number;
}): Promise<{ close(): Promise<void>; enqueue: FieldEnqueue & { queue: Queue<FieldJobData> } }> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const enqueue = createBullFieldEnqueue(deps.redisUrl);
  const opts = { removeOnComplete: true, removeOnFail: true };
  await enqueue.queue.upsertJobScheduler("terrain-rattrapage", { pattern: "*/5 * * * *" }, { name: "rattrapage", data: { kind: "rattrapage" }, opts });
  await enqueue.queue.upsertJobScheduler("terrain-purge", { pattern: "0 3 * * *", tz: "Europe/Paris" }, { name: "purge", data: { kind: "purge" }, opts });
  const base = { db: deps.db, now, transcriber: deps.transcriber, llm: deps.llm, enqueue, log };
  const connection = redisConnection(deps.redisUrl, "worker");
  connection.on("error", () => log("redis_error"));
  const worker = new Worker<FieldJobData>(
    FIELD_QUEUE,
    async (job) => {
      // Aucune exception vers la file : un essai raté est déjà compté en base, et le rattrapage reprend le reste.
      try {
        const d = job.data;
        if (d.kind === "transcrire") log("terrain_transcrire", { reportId: d.reportId, issue: await runTranscribe(base, d) });
        else if (d.kind === "classer") log("terrain_classer", { reportId: d.reportId, issue: await runRouting(base, d) });
        else if (d.kind === "rattrapage") {
          const r = await runFieldSweep(base);
          if (r.queued) log("terrain_rattrapage", r);
        } else log("terrain_purge", await runVocalPurge(base));
      } catch (e) {
        log("terrain_erreur", { kind: job.data.kind, error: e instanceof Error ? e.name : "inconnue" });
      }
    },
    { connection, concurrency: deps.concurrency ?? 2 },
  );
  worker.on("error", () => log("worker_error"));
  return {
    enqueue,
    async close() {
      await worker.close();
      await enqueue.close();
      connection.disconnect();
    },
  };
}
