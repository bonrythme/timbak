import { and, eq, isNull, sql } from "drizzle-orm";
import type { Tx } from "./org-context.js";
import { auditLogs, bankMatches } from "./schema/index.js";

/*
 * Liens entre paiements de facture et pointages du relevé (T2.4 étape 2, ADR-031), utilisés côté facture sans
 * dépendre du reste de la banque.
 */

const ORG = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
const USER = sql`nullif(current_setting('app.user_id', true), '')::uuid`;

/** Pointage vivant (non annulé) qui porte ce paiement, s'il y en a un. */
export async function liveMatchOfPayment(tx: Tx, paymentId: string): Promise<typeof bankMatches.$inferSelect | undefined> {
  const [m] = await tx
    .select()
    .from(bankMatches)
    .where(and(eq(bankMatches.paymentId, paymentId), isNull(bankMatches.cancelsMatchId), sql`NOT EXISTS (SELECT 1 FROM bank_matches c WHERE c.cancels_match_id = ${bankMatches.id})`));
  return m;
}

/** « Corriger cette facture » : le pointage suit le paiement reporté (annulation, puis lien vers le nouveau paiement). */
export async function moveMatchToPayment(tx: Tx, fromPaymentId: string, toPaymentId: string): Promise<void> {
  const m = await liveMatchOfPayment(tx, fromPaymentId);
  if (!m || !m.lineId) return;
  const [c] = await tx
    .insert(bankMatches)
    .values({ organizationId: ORG, lineId: m.lineId, kind: m.kind, paymentId: m.paymentId, cancelsMatchId: m.id, createdBy: USER })
    .returning({ id: bankMatches.id });
  const [n] = await tx.insert(bankMatches).values({ organizationId: ORG, lineId: m.lineId, kind: "PAIEMENT_RELIE", paymentId: toPaymentId, createdBy: USER }).returning({ id: bankMatches.id });
  await tx.insert(auditLogs).values([
    { organizationId: ORG, userId: USER, action: "BANK_UNMATCHED", entityType: "BANK_MATCH", entityId: c!.id },
    { organizationId: ORG, userId: USER, action: "BANK_MATCHED", entityType: "BANK_MATCH", entityId: n!.id },
  ]);
}
