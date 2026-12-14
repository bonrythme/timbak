import { listOrgsToSync, orgTerritory, withOrgContext, type Db } from "@timbak/db";
import { isReportHour } from "@timbak/shared";
import { DelayedError, Queue, Worker, type Job } from "bullmq";
import { JOB_OPTIONS, redisConnection, SCHEDULE_TIMEOUT_MS } from "../actions/bull-scheduler.js";
import type { EInvoicePlatform } from "../providers/einvoice.js";
import { runReports } from "./report-job.js";
import { runOutgoing } from "./send-job.js";
import { runStatusRequest } from "./status-job.js";
import { syncOrg } from "./sync.js";

/*
 * File des factures électroniques (T2.4 étape 3a, ADR-032). Seulement des identifiants dans Redis. Toutes les
 * 15 minutes (planificateur BullMQ `upsertJobScheduler`, doc « Job Schedulers » consultée le 2026-12-14, v6.7.14),
 * une tâche « toutes » ajoute une lecture par entreprise branchée ; [Actualiser] ajoute la même lecture, avec le même
 * identifiant : jamais deux lectures en file pour une entreprise. Le verrou en base fait foi de toute façon.
 */
export const EINVOICE_QUEUE = "einvoice";
export const SYNC_EVERY_MS = 15 * 60_000;
const REPEAT_ID = "einvoice-toutes";

export type EinvoiceJob =
  | { kind: "toutes" }
  | { kind: "lire"; orgId: string }
  | { kind: "statut"; orgId: string; requestId: string }
  | { kind: "depot"; orgId: string; outgoingId: string }
  | { kind: "declarer"; orgId: string };

export interface EinvoiceQueue {
  /** Lecture d'une entreprise (identifiant de tâche fixe par entreprise) ; rejette vite si la file est injoignable. */
  enqueueSync(orgId: string): Promise<void>;
  /** Envoi d'un statut à l'heure prévue (identifiant = demande). */
  scheduleStatus(orgId: string, requestId: string, delayMs: number): Promise<void>;
  unscheduleStatus(requestId: string): Promise<void>;
  /** Dépôt d'une de nos factures, tout de suite (identifiant = essai de dépôt). Étape 3b. */
  scheduleDeposit(orgId: string, outgoingId: string): Promise<void>;
  /** Déclarations de la nuit d'une entreprise (identifiant fixe : jamais deux en file). Étape 3c. */
  enqueueReports(orgId: string): Promise<void>;
  close(): Promise<void>;
}

const syncJobId = (orgId: string) => `lire-${orgId}`;
const statusJobId = (requestId: string) => `statut-${requestId}`;
const depositJobId = (outgoingId: string) => `depot-${outgoingId}`;
const reportsJobId = (orgId: string) => `declarer-${orgId}`;

function withTimeout<T>(p: Promise<T>, ms = SCHEDULE_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("file injoignable")), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export function createBullEinvoiceQueue(redisUrl: string): EinvoiceQueue & { queue: Queue<EinvoiceJob> } {
  const connection = redisConnection(redisUrl, "queue");
  connection.on("error", () => {});
  const queue = new Queue<EinvoiceJob>(EINVOICE_QUEUE, { connection });
  queue.on("error", () => {});
  const add = async (job: EinvoiceJob, jobId: string, delay = 0) => {
    const added = queue.add(job.kind, job, { ...JOB_OPTIONS, jobId, delay });
    added.catch(() => {});
    await withTimeout(added);
  };
  return {
    queue,
    enqueueSync: (orgId) => add({ kind: "lire", orgId }, syncJobId(orgId)),
    scheduleStatus: (orgId, requestId, delayMs) => add({ kind: "statut", orgId, requestId }, statusJobId(requestId), delayMs),
    async unscheduleStatus(requestId) {
      await withTimeout(queue.remove(statusJobId(requestId)));
    },
    scheduleDeposit: (orgId, outgoingId) => add({ kind: "depot", orgId, outgoingId }, depositJobId(outgoingId)),
    enqueueReports: (orgId) => add({ kind: "declarer", orgId }, reportsJobId(orgId)),
    async close() {
      await withTimeout(queue.close()).catch(() => {});
      connection.disconnect();
    },
  };
}

/** Tests : file en mémoire. */
export function createMemoryEinvoiceQueue(): EinvoiceQueue & {
  syncs: string[];
  statuses: Map<string, { orgId: string; delayMs: number }>;
  deposits: { orgId: string; outgoingId: string }[];
  reports: string[];
  failNext(): void;
} {
  const syncs: string[] = [];
  const reports: string[] = [];
  const deposits: { orgId: string; outgoingId: string }[] = [];
  const statuses = new Map<string, { orgId: string; delayMs: number }>();
  let fail = false;
  const check = () => {
    if (fail) {
      fail = false;
      throw new Error("file indisponible (simulé)");
    }
  };
  return {
    syncs,
    statuses,
    deposits,
    reports,
    failNext: () => {
      fail = true;
    },
    async enqueueSync(orgId) {
      check();
      if (!syncs.includes(orgId)) syncs.push(orgId);
    },
    async scheduleStatus(orgId, requestId, delayMs) {
      check();
      statuses.set(requestId, { orgId, delayMs });
    },
    async unscheduleStatus(requestId) {
      statuses.delete(requestId);
    },
    async scheduleDeposit(orgId, outgoingId) {
      check();
      deposits.push({ orgId, outgoingId });
    },
    async enqueueReports(orgId) {
      check();
      if (!reports.includes(orgId)) reports.push(orgId);
    },
    async close() {},
  };
}

export interface EinvoiceWorkerDeps {
  db: Db;
  platform: EInvoicePlatform;
  tokenKey: Buffer;
  redisUrl: string;
  now?: () => Date;
  log?: (event: string, fields?: Record<string, string | number>) => void;
}

/** Worker des factures électroniques : lit, planifie, envoie. Ne journalise que des identifiants et des codes. */
export async function startEinvoiceWorker(deps: EinvoiceWorkerDeps): Promise<{ close(): Promise<void> }> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const q = createBullEinvoiceQueue(deps.redisUrl);
  await q.queue.upsertJobScheduler(REPEAT_ID, { every: SYNC_EVERY_MS }, { name: "toutes", data: { kind: "toutes" }, opts: { removeOnComplete: true, removeOnFail: true } });
  const connection = redisConnection(deps.redisUrl, "worker");
  connection.on("error", () => log("redis_error"));
  const worker = new Worker<EinvoiceJob>(
    EINVOICE_QUEUE,
    async (job: Job<EinvoiceJob>, token?: string) => {
      const data = job.data;
      if (data.kind === "toutes") {
        const orgs = await listOrgsToSync(deps.db);
        for (const orgId of orgs) await q.enqueueSync(orgId).catch(() => log("lecture_non_planifiee", { orgId }));
        log("lectures_planifiees", { count: orgs.length });
        // Étape 3c : déclarations entre 01:00 et 01:59, heure du territoire (une passe de 15 minutes au moins tombe
        // dans l'heure ; la tâche ne refait rien de ce qui est déjà parti).
        for (const orgId of orgs) {
          const territory = await withOrgContext(deps.db, { orgId, role: "SYSTEM" }, (tx) => orgTerritory(tx));
          if (isReportHour(now(), territory)) await q.enqueueReports(orgId).catch(() => log("declarations_non_planifiees", { orgId }));
        }
        return;
      }
      if (data.kind === "lire") {
        const r = await syncOrg({ db: deps.db, platform: deps.platform, tokenKey: deps.tokenKey, now, log }, data.orgId);
        log("lecture", "error" in r ? { orgId: data.orgId, error: r.error } : { orgId: data.orgId, invoices: r.invoices, events: r.events });
        return;
      }
      if (data.kind === "declarer") {
        const r = await runReports({ db: deps.db, platform: deps.platform, tokenKey: deps.tokenKey, now, log }, data.orgId);
        if ("retryAt" in r) {
          // Lecture en cours pour cette entreprise : repoussée, jamais abandonnée (revue C1).
          await job.moveToDelayed(r.retryAt.getTime(), token);
          throw new DelayedError();
        }
        log("declarations", { orgId: data.orgId, result: "error" in r ? r.error : "skipped" in r ? r.skipped : `envoyes:${r.sent},refuses:${r.refused}` });
        return;
      }
      if (data.kind === "depot") {
        const d = await runOutgoing({ db: deps.db, platform: deps.platform, tokenKey: deps.tokenKey, now }, data.orgId, data.outgoingId);
        if (typeof d === "object") {
          await job.moveToDelayed(d.retryAt.getTime(), token);
          throw new DelayedError();
        }
        log("depot", { outgoingId: data.outgoingId, result: d });
        return;
      }
      const r = await runStatusRequest({ db: deps.db, platform: deps.platform, tokenKey: deps.tokenKey, now }, data.orgId, data.requestId);
      if (typeof r === "object") {
        // Trop tôt, ou lecture en cours pour cette entreprise : repoussé (doc BullMQ « moveToDelayed » + DelayedError).
        await job.moveToDelayed(r.retryAt.getTime(), token);
        throw new DelayedError();
      }
      log("statut", { requestId: data.requestId, result: r });
    },
    // Une tâche dont le processus meurt n'est jamais rejouée (un envoi de statut ne part qu'une fois) ; la lecture
    // planifiée repasse de toute façon dans 15 minutes.
    { connection, concurrency: 5, maxStalledCount: 0 },
  );
  worker.on("failed", (job) => log("tache_en_erreur", { kind: job?.data.kind ?? "?" }));
  worker.on("error", () => log("worker_error"));
  return {
    async close() {
      await worker.close();
      await q.close();
      connection.disconnect();
    },
  };
}
