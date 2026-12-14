import type { InvoiceState } from "./constants.js";

/** Reste à payer = TTC − avoirs émis − paiements (annulations de paiement déjà retirées). Négatif : à rembourser. */
export function invoiceBalance(i: { totalTtcCents: number; creditedTtcCents: number; paidCents: number }): number {
  return i.totalTtcCents - i.creditedTtcCents - i.paidCents;
}

/** État affiché d'une facture émise. « En retard » reste en ambre à l'écran (jamais de rouge). */
export function invoiceState(i: { totalTtcCents: number; creditedTtcCents: number; paidCents: number; dueOn: string }, today: string): InvoiceState {
  const balance = invoiceBalance(i);
  if (i.creditedTtcCents >= i.totalTtcCents && i.paidCents === 0) return "ANNULEE_PAR_AVOIR";
  if (balance < 0) return "A_REMBOURSER";
  if (balance === 0) return "PAYEE";
  return today > i.dueOn ? "EN_RETARD" : "A_PAYER";
}
