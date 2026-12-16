import {
  claimPendingAction,
  depotSendState,
  finishPendingAction,
  getInvoicePdf,
  getRequest,
  setRequestStatus,
  getQuotePdf,
  organizations,
  readVersionFile,
  recordDepotEmailed,
  recordDocumentEmailed,
  recordInvoiceEmailed,
  recordInvoiceReminded,
  recordQuoteEmailed,
  reminderGuardState,
  sweepPendingActions,
  users,
  withOrgContext,
  type Db,
} from "@timbak/db";
import { parseActionPayload } from "@timbak/shared";
import { eq } from "drizzle-orm";
import { validLinkUrl, type DepotLinkConfig } from "../folders/depot-link.js";
import type { EmailSender } from "../providers/email.js";
import { executeAction, type ExecutionContext } from "./executors.js";
import type { ActionJob, ActionScheduler } from "./scheduler.js";

export interface ProcessDeps {
  db: Db;
  email: EmailSender;
  now: () => Date;
  /** Réglage du lien de dépôt (T3.3) : sans lui, un envoi de lien échoue sans rien envoyer. */
  depot?: DepotLinkConfig | null;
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

  const action = claim.claimed;
  // Le PDF d'un devis est relu dans l'entreprise de l'action seulement (RLS), au moment de l'envoi.
  const loadQuotePdf = (quoteId: string) => withOrgContext(deps.db, system, (tx) => getQuotePdf(tx, quoteId));
  const loadInvoicePdf = (invoiceId: string) => withOrgContext(deps.db, system, (tx) => getInvoicePdf(tx, invoiceId));
  const loadReminderState = (invoiceId: string) => withOrgContext(deps.db, system, (tx) => reminderGuardState(tx, invoiceId));
  const loadDocumentFile = (documentId: string, seq: number) => withOrgContext(deps.db, system, (tx) => readVersionFile(tx, documentId, seq));
  const loadDepotState = (folderId: string) =>
    withOrgContext(deps.db, system, async (tx) => {
      const s = await depotSendState(tx, folderId);
      return s ? { archived: s.archived, linkId: s.link?.id ?? null, url: validLinkUrl(deps.depot, s.link, deps.now()), openPieceIds: s.openPieceIds } : null;
    });
  const loadRequestContact = (requestId: string) =>
    withOrgContext(deps.db, system, async (tx) => {
      const r = await getRequest(tx, requestId);
      return r ? { email: r.contact.email, confirmed: r.contactConfirmed, status: r.status } : null;
    });
  const result = await executeAction(action.kind, action.payload, { email: deps.email, loadQuotePdf, loadInvoicePdf, loadReminderState, loadDocumentFile, loadDepotState, loadRequestContact }, claim.context);
  await withOrgContext(deps.db, system, async (tx) => {
    await finishPendingAction(tx, { id: job.actionId, outcome: result.ok ? null : result.outcome });
    if (result.ok && action.kind === "QUOTE_EMAIL") {
      const p = parseActionPayload("QUOTE_EMAIL", action.payload);
      if (p.ok) await recordQuoteEmailed(tx, { quoteId: p.payload.quoteId, userId: action.approvedBy, sha256: p.payload.pdfSha256 });
    }
    if (result.ok && action.kind === "INVOICE_EMAIL") {
      const p = parseActionPayload("INVOICE_EMAIL", action.payload);
      if (p.ok) await recordInvoiceEmailed(tx, { invoiceId: p.payload.invoiceId, userId: action.approvedBy, sha256: p.payload.pdfSha256 });
    }
    if (result.ok && action.kind === "INVOICE_REMINDER") {
      const p = parseActionPayload("INVOICE_REMINDER", action.payload);
      if (p.ok) await recordInvoiceReminded(tx, { invoiceId: p.payload.invoiceId, userId: action.approvedBy, sha256: p.payload.pdfSha256 });
    }
    if (result.ok && action.kind === "DOCUMENT_EMAIL") {
      const p = parseActionPayload("DOCUMENT_EMAIL", action.payload);
      if (p.ok) await recordDocumentEmailed(tx, { documentId: p.payload.documentId, userId: action.approvedBy, sha256: p.payload.sha256 });
    }
    if (result.ok && action.kind === "DEPOT_EMAIL") {
      const p = parseActionPayload("DEPOT_EMAIL", action.payload);
      if (p.ok) await recordDepotEmailed(tx, { folderId: p.payload.folderId, userId: action.approvedBy, now: deps.now() });
    }
    if (result.ok && action.kind === "REQUEST_REPLY") {
      const p = parseActionPayload("REQUEST_REPLY", action.payload);
      if (p.ok) await setRequestStatus(tx, p.payload.requestId, "TRAITEE", ["NOUVELLE", "A_TRAITER"]);
    }
  });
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
