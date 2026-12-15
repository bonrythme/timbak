import { listOrgsToRemind, orgTerritory, prepareReminders, withOrgContext, type Db } from "@timbak/db";
import { isReminderHour, localDate } from "@timbak/shared";
import { Queue, Worker } from "bullmq";
import { runFolderReminderPass } from "../folders/reminder-pass.js";
import { redisConnection } from "./bull-scheduler.js";

/*
 * Passage horaire des relances d'impayés (T2.5, ADR-035). Le code prépare, le dirigeant tranche : ce passage ne fait
 * qu'écrire des actions « à valider » (niveau 2), jamais d'envoi. Chaque entreprise à son heure locale (≥ 08:00), avec
 * « aujourd'hui » au fuseau de son territoire (ADR-028). Aucun appel à l'assistant. Seuls des identifiants et des
 * nombres sont journalisés.
 */
type Log = (event: string, fields?: Record<string, string | number>) => void;
export interface ReminderPassDeps {
  db: Db;
  now: () => Date;
  /** Entreprises à parcourir ; par défaut la fonction `reminders_private` (tests : liste fixée). */
  orgs?: () => Promise<string[]>;
  log?: Log;
}

export async function runReminderPass(deps: ReminderPassDeps): Promise<{ orgs: number; prepared: number }> {
  const log = deps.log ?? (() => {});
  const orgs = await (deps.orgs ?? (() => listOrgsToRemind(deps.db)))();
  let visited = 0;
  let prepared = 0;
  for (const orgId of orgs) {
    try {
      const n = await withOrgContext(deps.db, { orgId, role: "SYSTEM" }, async (tx) => {
        const territory = await orgTerritory(tx);
        const now = deps.now();
        if (!isReminderHour(now, territory)) return null;
        const r = await prepareReminders(tx, localDate(now, territory));
        // Identifiants seulement : jamais d'adresse ni de nom dans les journaux.
        for (const invoiceId of r.skipped ?? []) log("relance_impossible", { orgId, invoiceId });
        return r.prepared;
      });
      if (n === null) continue;
      visited++;
      prepared += n;
    } catch (e) {
      log("relances_en_erreur", { orgId, error: e instanceof Error ? e.name : "inconnue" });
    }
  }
  return { orgs: visited, prepared };
}

export const REMINDER_QUEUE = "relances";
const REPEAT_ID = "relances-chaque-heure";

/**
 * Planification (doc BullMQ « Job Schedulers », `upsertJobScheduler` avec un motif cron, consultée le 14/12/2026) :
 * à la 1re minute de chaque heure ; une heure manquée est rattrapée au passage suivant (aucun doublon possible).
 */
export async function startReminderWorker(deps: { db: Db; redisUrl: string; now?: () => Date; log?: Log }): Promise<{ close(): Promise<void> }> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const queueConn = redisConnection(deps.redisUrl, "queue");
  queueConn.on("error", () => {});
  const queue = new Queue(REMINDER_QUEUE, { connection: queueConn });
  queue.on("error", () => {});
  await queue.upsertJobScheduler(REPEAT_ID, { pattern: "1 * * * *" }, { name: "passage", data: {}, opts: { removeOnComplete: true, removeOnFail: true } });
  const connection = redisConnection(deps.redisUrl, "worker");
  connection.on("error", () => log("redis_error"));
  const worker = new Worker(
    REMINDER_QUEUE,
    async () => {
      const r = await runReminderPass({ db: deps.db, now, log });
      log("relances_preparees", { orgs: r.orgs, prepared: r.prepared });
      // Même passage horaire : relances des dossiers administratifs incomplets (T3.3, ADR-042).
      const d = await runFolderReminderPass({ db: deps.db, now, log });
      log("relances_dossiers_preparees", { orgs: d.orgs, prepared: d.prepared });
    },
    { connection, concurrency: 1 },
  );
  worker.on("error", () => log("worker_error"));
  return {
    async close() {
      await worker.close();
      await queue.close();
      connection.disconnect();
      queueConn.disconnect();
    },
  };
}
