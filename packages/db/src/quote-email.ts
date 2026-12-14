import { defaultQuoteEmail, quoteAttachmentName, type QuoteEmailDraft, type QuoteEmailRequest } from "@timbak/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "./org-context.js";
import { createPendingAction, payloadSha256 } from "./pending-actions.js";
import { getQuote, getQuotePdf } from "./quotes.js";
import { clients, organizations, pendingActions, quotes, users } from "./schema/index.js";

/**
 * Envoi d'un devis signé au client (T2.2 étape 2, ADR-027). Le dirigeant prépare l'envoi ; il part seulement par
 * le moteur d'actions (validation par un ADMIN, délai d'annulation de 5 s). Le PDF n'est jamais recopié dans
 * l'action : seule son empreinte l'est, revérifiée par l'exécuteur au moment de l'envoi.
 */
export type QuoteEmailError = "INTROUVABLE" | "PAS_ENVOYABLE" | "ENVOI_EN_COURS";
const SENDABLE = new Set(["SIGNE", "ACCEPTE"]);

export async function getQuoteEmailDraft(tx: Tx, id: string, today: string, userId: string): Promise<QuoteEmailDraft | { error: QuoteEmailError }> {
  const q = await getQuote(tx, id, today);
  if (!q) return { error: "INTROUVABLE" };
  if (!SENDABLE.has(q.status) || !q.number) return { error: "PAS_ENVOYABLE" };
  const [org] = await tx.select({ name: organizations.name, legalName: organizations.legalName }).from(organizations);
  const [me] = await tx.select({ displayName: users.displayName }).from(users).where(eq(users.id, userId));
  const companyName = org?.legalName ?? org?.name ?? "";
  const m = defaultQuoteEmail({ number: q.number, companyName, senderName: me?.displayName ?? null, totalTtcCents: q.totalTtcCents, validUntil: q.validUntil });
  // Adresse : la fiche client actuelle (l'adresse email n'est pas figée sur le devis).
  const [c] = q.client ? await tx.select({ email: clients.email, name: clients.name }).from(clients).where(eq(clients.id, q.client.id)) : [];
  return {
    quoteNumber: q.number,
    to: c?.email ?? "",
    toName: c?.name ?? null,
    subject: m.subject,
    text: m.text,
    totalTtcCents: q.totalTtcCents,
    attachmentName: quoteAttachmentName(q.number),
  };
}

export async function prepareQuoteEmail(tx: Tx, input: { orgId: string; quoteId: string; req: QuoteEmailRequest }): Promise<{ actionId: string; payloadSha256: string } | { error: QuoteEmailError }> {
  // Verrou sur le devis : deux demandes simultanées pour le même devis passent l'une après l'autre.
  const [q] = await tx.select({ status: quotes.status, number: quotes.number, total: quotes.totalTtcCents, clientId: quotes.clientId }).from(quotes).where(eq(quotes.id, input.quoteId)).for("update");
  if (!q) return { error: "INTROUVABLE" };
  if (!SENDABLE.has(q.status) || !q.number || q.total === null) return { error: "PAS_ENVOYABLE" };
  const [inFlight] = await tx
    .select({ id: pendingActions.id })
    .from(pendingActions)
    .where(and(eq(pendingActions.kind, "QUOTE_EMAIL"), inArray(pendingActions.status, ["PENDING_APPROVAL", "APPROVED", "EXECUTING"]), sql`${pendingActions.payload}->>'quoteId' = ${input.quoteId}`))
    .limit(1);
  if (inFlight) return { error: "ENVOI_EN_COURS" };
  const doc = await getQuotePdf(tx, input.quoteId);
  if (!doc) return { error: "PAS_ENVOYABLE" };
  if (input.req.saveEmailOnClient && q.clientId) await tx.update(clients).set({ email: input.req.to, updatedAt: sql`now()` }).where(eq(clients.id, q.clientId));
  const toName = input.req.toName?.trim();
  const payload = {
    quoteId: input.quoteId,
    quoteNumber: q.number,
    pdfSha256: doc.sha256,
    totalTtcCents: q.total,
    to: input.req.to,
    ...(toName ? { toName } : {}),
    subject: input.req.subject,
    text: input.req.text,
  };
  const { id } = await createPendingAction(tx, { orgId: input.orgId, kind: "QUOTE_EMAIL", payload, source: "dirigeant" });
  return { actionId: id, payloadSha256: payloadSha256("QUOTE_EMAIL", payload) };
}
