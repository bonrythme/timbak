import type { Db } from "@timbak/db";
import { Queue, Worker } from "bullmq";
import { redisConnection, SCHEDULE_TIMEOUT_MS } from "../actions/bull-scheduler.js";
import type { EmailSender } from "../providers/email.js";
import { runConservation } from "./job.js";

/*
 * File « conservation » (T4.3 1b, ADR-048) : un seul passage, chaque nuit à 03:45 heure de Paris (après la purge des
 * vocaux à 03:00 et celle des demandes à 03:15). Aucune exception vers la file : tout est rejoué la nuit suivante.
 */
export const CONSERVATION_QUEUE = "conservation";
type Log = (event: string, fields?: Record<string, string | number>) => void;

function withTimeout<T>(p: Promise<T>, ms = SCHEDULE_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("file injoignable")), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export async function startConservationWorker(deps: { db: Db; redisUrl: string; email: EmailSender; now?: () => Date; log?: Log }): Promise<{ close(): Promise<void> }> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const qConn = redisConnection(deps.redisUrl, "queue");
  qConn.on("error", () => {});
  const queue = new Queue(CONSERVATION_QUEUE, { connection: qConn });
  queue.on("error", () => {});
  await queue.upsertJobScheduler("conservation-nuit", { pattern: "45 3 * * *", tz: "Europe/Paris" }, { name: "nuit", data: {}, opts: { removeOnComplete: true, removeOnFail: true } });
  const connection = redisConnection(deps.redisUrl, "worker");
  connection.on("error", () => log("redis_error"));
  const worker = new Worker(
    CONSERVATION_QUEUE,
    async () => {
      try {
        await runConservation({ db: deps.db, email: deps.email, now, log });
      } catch (e) {
        log("conservation_erreur", { error: e instanceof Error ? e.name : "inconnue" });
      }
    },
    { connection, concurrency: 1 },
  );
  worker.on("error", () => log("worker_error"));
  return {
    async close() {
      await worker.close();
      await withTimeout(queue.close()).catch(() => {});
      qConn.disconnect();
      connection.disconnect();
    },
  };
}
