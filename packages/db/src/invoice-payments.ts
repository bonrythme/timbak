import { and, eq, sql } from "drizzle-orm";
import type { PaymentRequest } from "@timbak/shared";
import { liveMatchOfPayment } from "./bank-links.js";
import { cancelPaymentReport, queuePaymentReport } from "./einvoice-outgoing.js";
import { lockInvoice } from "./invoices.js";
import { withdrawStaleReminders } from "./reminders.js";
import { netCashed } from "./micro.js";
import type { Tx } from "./org-context.js";
import { auditLogs, invoicePayments } from "./schema/index.js";

/*
 * Paiements notés par le dirigeant (T2.3). Ajout seulement : une erreur se rattrape par une ligne d'annulation, rien
 * n'est effacé. Jamais proposé par l'assistant (niveau 3, CLAUDE.md §6). Journal à chaque fois.
 */

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
const USER = sql`nullif(current_setting('app.user_id', true), '')::uuid`;

export type PaymentError = "INTROUVABLE" | "PAS_UNE_FACTURE_EMISE";

/** Paiement reçu (partiel permis). Facture émise, pas un avoir ; la facture est verrouillée. */
export async function recordPayment(tx: Tx, invoiceId: string, req: PaymentRequest, userId: string): Promise<{ id: string } | { error: PaymentError }> {
  const inv = await lockInvoice(tx, invoiceId);
  if (!inv) return { error: "INTROUVABLE" };
  if (inv.kind === "AVOIR" || inv.status !== "EMISE") return { error: "PAS_UNE_FACTURE_EMISE" };
  const [p] = await tx
    .insert(invoicePayments)
    .values({ organizationId: ORG, invoiceId, paidOn: req.paidOn, method: req.method, amountCents: req.amountCents, createdBy: userId })
    .returning({ id: invoicePayments.id });
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: USER, action: "INVOICE_PAYMENT_RECORDED", entityType: "INVOICE_PAYMENT", entityId: p!.id });
  // T2.4 étape 3b (ADR-033) : « Encaissée » envoyé à la lecture suivante si la facture est déposée et que la règle le demande.
  await queuePaymentReport(tx, p!.id);
  // T2.5 (ADR-035) : le reste à payer a changé, la relance à valider n'est plus juste.
  await withdrawStaleReminders(tx, invoiceId);
  return { id: p!.id };
}

/** « Annuler ce paiement » : une ligne d'annulation de même montant s'ajoute (une seule par paiement). */
export async function cancelPayment(tx: Tx, invoiceId: string, paymentId: string, userId: string): Promise<"OK" | PaymentError | "PAIEMENT_INTROUVABLE" | "PAIEMENT_DEJA_ANNULE" | "REMBOURSEMENT_A_ANNULER" | "POINTE_SUR_RELEVE"> {
  const inv = await lockInvoice(tx, invoiceId);
  if (!inv) return "INTROUVABLE";
  if (inv.kind === "AVOIR" || inv.status !== "EMISE") return "PAS_UNE_FACTURE_EMISE";
  const [p] = await tx
    .select()
    .from(invoicePayments)
    .where(and(eq(invoicePayments.id, paymentId), eq(invoicePayments.invoiceId, invoiceId)));
  if (!p || p.cancelsPaymentId) return "PAIEMENT_INTROUVABLE";
  const [already] = await tx.select({ id: invoicePayments.id }).from(invoicePayments).where(eq(invoicePayments.cancelsPaymentId, paymentId));
  if (already) return "PAIEMENT_DEJA_ANNULE";
  // T2.4 étape 2 (ADR-031) : un paiement pointé sur le relevé se dépointe dans « Ma banque », pas ici.
  if (await liveMatchOfPayment(tx, paymentId)) return "POINTE_SUR_RELEVE";
  // T2.4 (ADR-030) : un client remboursé garde son remboursement ; l'annuler d'abord, sinon l'encaissé deviendrait négatif.
  if ((await netCashed(tx, invoiceId)) - p.amountCents < 0) return "REMBOURSEMENT_A_ANNULER";
  const [c] = await tx
    .insert(invoicePayments)
    .values({ organizationId: ORG, invoiceId, paidOn: p.paidOn, method: p.method, amountCents: p.amountCents, cancelsPaymentId: paymentId, note: "Paiement annulé", createdBy: userId })
    .returning({ id: invoicePayments.id });
  await tx.insert(auditLogs).values({ organizationId: ORG, userId: USER, action: "INVOICE_PAYMENT_CANCELLED", entityType: "INVOICE_PAYMENT", entityId: paymentId });
  // Étape 3b : « Encaissée » pas encore parti → annulé ; déjà parti → reste (annulation déjà au journal).
  await cancelPaymentReport(tx, paymentId, new Date());
  await withdrawStaleReminders(tx, invoiceId);
  void c;
  return "OK";
}
