import { defaultInvoiceEmail, invoiceAttachmentName, type InvoiceEmailDraft, type QuoteEmailRequest } from "@timbak/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getInvoice, getInvoicePdf } from "./invoices.js";
import type { Tx } from "./org-context.js";
import { createPendingAction, rejectPendingAction } from "./pending-actions.js";
import { auditLogs, clients, invoices, organizations, pendingActions, users } from "./schema/index.js";
import { isClientAnonymized } from "./anonymize.js";

/**
 * Envoi d'une facture ou d'un avoir émis au client (T2.3, ADR-028), copie de l'envoi du devis (ADR-027). Le dirigeant
 * prépare l'envoi ; il part seulement par le moteur d'actions (validation par un ADMIN, délai d'annulation de 5 s).
 * Le PDF n'est jamais recopié dans l'action : seule son empreinte l'est, revérifiée par l'exécuteur à l'envoi.
 */
export type InvoiceEmailError = "INTROUVABLE" | "PAS_ENVOYABLE" | "ENVOI_EN_COURS" | "CLIENT_ANONYMISE";
const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;

export async function getInvoiceEmailDraft(tx: Tx, id: string, today: string, userId: string): Promise<InvoiceEmailDraft | { error: InvoiceEmailError }> {
  const i = await getInvoice(tx, id, today);
  if (!i) return { error: "INTROUVABLE" };
  if (i.status !== "EMISE" || !i.number) return { error: "PAS_ENVOYABLE" };
  const [org] = await tx.select({ name: organizations.name, legalName: organizations.legalName }).from(organizations);
  const [me] = await tx.select({ displayName: users.displayName }).from(users).where(eq(users.id, userId));
  const companyName = org?.legalName ?? org?.name ?? "";
  const m = defaultInvoiceEmail({
    kind: i.kind,
    balance: i.deductions.length > 0,
    number: i.number,
    companyName,
    senderName: me?.displayName ?? null,
    totalTtcCents: i.totalTtcCents,
    dueOn: i.dueOn,
    creditedNumber: i.creditedInvoice?.number ?? null,
    // Partie par la plateforme (déposée, quel que soit le devenir chez le client), sauf rejet : l'email n'est qu'une copie.
    viaPlatform: !!i.einvoice && ["DEPOSEE", "RECUE", "APPROUVEE", "REFUSEE"].includes(i.einvoice.label),
  });
  // Adresse : la fiche client actuelle (l'adresse email n'est pas figée sur la facture).
  const [c] = i.client ? await tx.select({ email: clients.email, name: clients.name }).from(clients).where(eq(clients.id, i.client.id)) : [];
  return { invoiceNumber: i.number, to: c?.email ?? "", toName: c?.name ?? null, subject: m.subject, text: m.text, totalTtcCents: i.totalTtcCents, attachmentName: invoiceAttachmentName(i.number) };
}

/** Nom du destinataire tiré de la fiche client, coupé à 100 caractères (limite du contenu d'une action) sans casser un caractère. */
function recipientName(name: string | null | undefined): string | undefined {
  let out = "";
  for (const ch of Array.from((name ?? "").trim())) {
    if (out.length + ch.length > 100) break;
    out += ch;
  }
  return out.trim() || undefined;
}

export async function prepareInvoiceEmail(
  tx: Tx,
  input: { orgId: string; userId: string; invoiceId: string; req: QuoteEmailRequest },
): Promise<{ actionId: string; payloadSha256: string } | { error: InvoiceEmailError }> {
  // Verrou sur la facture : deux demandes simultanées pour la même facture passent l'une après l'autre.
  const [inv] = await tx
    .select({ status: invoices.status, number: invoices.number, total: invoices.totalTtcCents, clientId: invoices.clientId })
    .from(invoices)
    .where(eq(invoices.id, input.invoiceId))
    .for("update");
  if (!inv) return { error: "INTROUVABLE" };
  if (inv.status !== "EMISE" || !inv.number || inv.total === null) return { error: "PAS_ENVOYABLE" };
  if (await isClientAnonymized(tx, inv.clientId)) return { error: "CLIENT_ANONYMISE" };
  const previous = await tx
    .select({ id: pendingActions.id, status: pendingActions.status })
    .from(pendingActions)
    .where(and(eq(pendingActions.kind, "INVOICE_EMAIL"), inArray(pendingActions.status, ["PENDING_APPROVAL", "APPROVED", "EXECUTING"]), sql`${pendingActions.payload}->>'invoiceId' = ${input.invoiceId}`));
  // Seul un envoi validé (en délai ou en cours) bloque ; un ancien envoi jamais validé est écarté.
  if (previous.some((a) => a.status !== "PENDING_APPROVAL")) return { error: "ENVOI_EN_COURS" };
  for (const old of previous) await rejectPendingAction(tx, { id: old.id, userId: input.userId });
  const doc = await getInvoicePdf(tx, input.invoiceId);
  if (!doc) return { error: "PAS_ENVOYABLE" };
  const [client] = inv.clientId ? await tx.select({ name: clients.name }).from(clients).where(eq(clients.id, inv.clientId)) : [];
  if (input.req.saveEmailOnClient && inv.clientId) await tx.update(clients).set({ email: input.req.to, updatedAt: sql`now()` }).where(eq(clients.id, inv.clientId));
  const toName = recipientName(client?.name);
  const payload = {
    invoiceId: input.invoiceId,
    invoiceNumber: inv.number,
    pdfSha256: doc.sha256,
    totalTtcCents: inv.total,
    to: input.req.to,
    ...(toName ? { toName } : {}),
    subject: input.req.subject,
    text: input.req.text,
  };
  const created = await createPendingAction(tx, { orgId: input.orgId, kind: "INVOICE_EMAIL", payload, source: "dirigeant" });
  return { actionId: created.id, payloadSha256: created.payloadSha256 };
}

/** Après un envoi réussi (moteur d'actions) : journal INVOICE_EMAILED avec l'empreinte du PDF envoyé. */
export async function recordInvoiceEmailed(tx: Tx, input: { invoiceId: string; userId: string | null; sha256: string }): Promise<void> {
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: input.userId, action: "INVOICE_EMAILED", entityType: "INVOICE", entityId: input.invoiceId, sha256: input.sha256 });
}
