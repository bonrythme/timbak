import { Queue, Worker } from "bullmq";
import { JOB_OPTIONS, redisConnection, SCHEDULE_TIMEOUT_MS } from "../actions/bull-scheduler.js";
import { refreshAllCalendars, refreshCalendar, type RefreshDeps } from "./refresh.js";

/*
 * File « agendas » (T4.1, ADR-044) : passage toutes les 15 minutes, une lecture par agenda ; [Actualiser] ajoute une
 * lecture. Identifiant de job = agenda (jamais deux lectures du même agenda en attente). Rien de l'adresse n'est
 * journalisé : seulement l'identifiant de l'agenda et un code court.
 */
export const CALENDAR_QUEUE = "agendas";
type Log = (event: string, fields?: Record<string, string | number>) => void;
type CalendarJobData = { kind: "lecture"; orgId: string; sourceId: string } | { kind: "passage" };
export type CalendarEnqueue = (orgId: string, sourceId: string) => Promise<void>;

function withTimeout<T>(p: Promise<T>, ms = SCHEDULE_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("file injoignable")), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export function createBullCalendarEnqueue(redisUrl: string): { enqueue: CalendarEnqueue; queue: Queue<CalendarJobData>; close(): Promise<void> } {
  const connection = redisConnection(redisUrl, "queue");
  connection.on("error", () => {});
  const queue = new Queue<CalendarJobData>(CALENDAR_QUEUE, { connection });
  queue.on("error", () => {});
  return {
    queue,
    enqueue: async (orgId, sourceId) => {
      const added = queue.add("lecture", { kind: "lecture", orgId, sourceId }, { ...JOB_OPTIONS, jobId: `agenda-${sourceId}`, removeOnComplete: true, removeOnFail: true });
      added.catch(() => {});
      await withTimeout(added);
    },
    async close() {
      await withTimeout(queue.close()).catch(() => {});
      connection.disconnect();
    },
  };
}

export async function startCalendarWorker(deps: Omit<RefreshDeps, "now"> & { redisUrl: string; now?: () => Date; log?: Log; concurrency?: number }): Promise<{ close(): Promise<void> }> {
  const log = deps.log ?? (() => {});
  const base: RefreshDeps = { db: deps.db, urlKey: deps.urlKey, fetcher: deps.fetcher, now: deps.now ?? (() => new Date()), ...(deps.parse ? { parse: deps.parse } : {}) };
  const q = createBullCalendarEnqueue(deps.redisUrl);
  await q.queue.upsertJobScheduler("agendas-passage", { pattern: "*/15 * * * *" }, { name: "passage", data: { kind: "passage" }, opts: { removeOnComplete: true, removeOnFail: true } });
  const connection = redisConnection(deps.redisUrl, "worker");
  connection.on("error", () => log("redis_error"));
  const worker = new Worker<CalendarJobData>(
    CALENDAR_QUEUE,
    async (job) => {
      // Aucune exception vers la file : une lecture ratée est notée en base, le passage suivant reprend.
      try {
        const d = job.data;
        if (d.kind === "lecture") log("agenda_lecture", { sourceId: d.sourceId, issue: await refreshCalendar(base, d.orgId, d.sourceId) });
        else log("agendas_passage", { lectures: await refreshAllCalendars(base, q.enqueue) });
      } catch (e) {
        log("agendas_erreur", { kind: job.data.kind, error: e instanceof Error ? e.name : "inconnue" });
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
