import { claimPendingAction, finishPendingAction, organizations, sweepPendingActions, users, withOrgContext, type Db } from "@timbak/db";
import { eq } from "drizzle-orm";
import type { EmailSender } from "../providers/email.js";
import { executeAction, type ExecutionContext } from "./executors.js";
import type { ActionJob, ActionScheduler } from "./scheduler.js";

export interface ProcessDeps {
  db: Db;
  email: EmailSender;
  now: () => Date;
}

/**
 * Réveil d'une action validée (T1.2, ADR-022). La base fait foi : la réclamation (APPROVED → EXECUTING, même
 * validation, délai écoulé) est une seule mise à jour conditionnelle. Au plus un envoi : jamais de nouvel essai ;
 * si le processus s'arrête pendant l'envoi, le filet déclarera l'envoi « non confirmé ».
 */
export async function processActionJob(deps: ProcessDeps, job: ActionJob): Promise<"DONE" | "FAILED" | "SKIPPED" | { retryAt: Date }> {
  const system = { orgId: job.orgId, role: "SYSTEM" as const };
  const claim = await withOrgContext(deps.db, system, async (tx) => {
    const res = await claimPendingAction(tx, { id: job.actionId, approvalId: job.approvalId, now: deps.now() });
    if (!res.claimed) return res;
    const [org] = await tx.select({ name: organizations.name, legalName: organizations.legalName }).from(organizations).where(eq(organizations.id, job.orgId));
    const approver = res.claimed.approvedBy
      ? (await tx.select({ email: users.email }).from(users).where(eq(users.id, res.claimed.approvedBy)))[0]
      : undefined;
    const context: ExecutionContext = { fromName: org?.legalName ?? org?.name, replyTo: approver?.email ?? undefined };
    return { claimed: res.claimed, context };
  });
  if (!claim.claimed) return claim.executeAt ? { retryAt: claim.executeAt } : "SKIPPED";
  if (!("context" in claim)) return "SKIPPED";

  const result = await executeAction(claim.claimed.kind, claim.claimed.payload, { email: deps.email }, claim.context);
  await withOrgContext(deps.db, system, (tx) => finishPendingAction(tx, { id: job.actionId, outcome: result.ok ? null : result.outcome }));
  return result.ok ? "DONE" : "FAILED";
}

/** Filet de sécurité (chaque minute) : replanifie les réveils perdus, déclare « non confirmés » les envois bloqués. */
export async function runSweep(deps: { db: Db; scheduler: ActionScheduler; now: () => Date }): Promise<{ rescheduled: number; markedUncertain: number }> {
  const now = deps.now();
  const res = await sweepPendingActions(deps.db, now);
  for (const lost of res.lostWakeups) {
    await deps.scheduler.schedule({ orgId: lost.orgId, actionId: lost.actionId, approvalId: lost.approvalId }, Math.max(0, lost.executeAt.getTime() - now.getTime()));
  }
  return { rescheduled: res.lostWakeups.length, markedUncertain: res.markedUncertain };
}
