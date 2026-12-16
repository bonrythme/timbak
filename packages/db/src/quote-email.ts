import { defaultQuoteEmail, quoteAttachmentName, type QuoteEmailDraft, type QuoteEmailRequest } from "@timbak/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "./org-context.js";
import { createPendingAction, rejectPendingAction } from "./pending-actions.js";
import { getQuote, getQuotePdf } from "./quotes.js";
import { clients, organizations, pendingActions, quotes, users } from "./schema/index.js";
import { isClientAnonymized } from "./anonymize.js";

/**
 * Envoi d'un devis signé au client (T2.2 étape 2, ADR-027). Le dirigeant prépare l'envoi ; il part seulement par
 * le moteur d'actions (validation par un ADMIN, délai d'annulation de 5 s). Le PDF n'est jamais recopié dans
 * l'action : seule son empreinte l'est, revérifiée par l'exécuteur au moment de l'envoi.
 */
export type QuoteEmailError = "INTROUVABLE" | "PAS_ENVOYABLE" | "ENVOI_EN_COURS" | "CLIENT_ANONYMISE";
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

/** Nom du destinataire tiré de la fiche client, coupé à 100 caractères (limite du contenu d'une action) sans casser un caractère. */
function recipientName(name: string | null | undefined): string | undefined {
  const chars = Array.from((name ?? "").trim());
  let out = "";
  for (const ch of chars) {
    if (out.length + ch.length > 100) break;
    out += ch;
  }
  return out.trim() || undefined;
}

export async function prepareQuoteEmail(
  tx: Tx,
  input: { orgId: string; userId: string; quoteId: string; req: QuoteEmailRequest },
): Promise<{ actionId: string; payloadSha256: string } | { error: QuoteEmailError }> {
  // Verrou sur le devis : deux demandes simultanées pour le même devis passent l'une après l'autre.
  const [q] = await tx.select({ status: quotes.status, number: quotes.number, total: quotes.totalTtcCents, clientId: quotes.clientId }).from(quotes).where(eq(quotes.id, input.quoteId)).for("update");
  if (!q) return { error: "INTROUVABLE" };
  if (!SENDABLE.has(q.status) || !q.number || q.total === null) return { error: "PAS_ENVOYABLE" };
  if (await isClientAnonymized(tx, q.clientId)) return { error: "CLIENT_ANONYMISE" };
  const previous = await tx
    .select({ id: pendingActions.id, status: pendingActions.status })
    .from(pendingActions)
    .where(and(eq(pendingActions.kind, "QUOTE_EMAIL"), inArray(pendingActions.status, ["PENDING_APPROVAL", "APPROVED", "EXECUTING"]), sql`${pendingActions.payload}->>'quoteId' = ${input.quoteId}`));
  // Seul un envoi validé (en attente du délai ou en cours) bloque. Un ancien envoi jamais validé (réseau coupé après
  // [Annuler], écran fermé) est écarté : il ne partirait jamais et bloquerait le dirigeant sans raison visible.
  if (previous.some((a) => a.status !== "PENDING_APPROVAL")) return { error: "ENVOI_EN_COURS" };
  for (const old of previous) await rejectPendingAction(tx, { id: old.id, userId: input.userId });
  const doc = await getQuotePdf(tx, input.quoteId);
  if (!doc) return { error: "PAS_ENVOYABLE" };
  const [client] = q.clientId ? await tx.select({ name: clients.name }).from(clients).where(eq(clients.id, q.clientId)) : [];
  if (input.req.saveEmailOnClient && q.clientId) await tx.update(clients).set({ email: input.req.to, updatedAt: sql`now()` }).where(eq(clients.id, q.clientId));
  const toName = recipientName(client?.name);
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
  const created = await createPendingAction(tx, { orgId: input.orgId, kind: "QUOTE_EMAIL", payload, source: "dirigeant" });
  return { actionId: created.id, payloadSha256: created.payloadSha256 };
}
