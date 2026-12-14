import type { InvoiceState } from "./constants.js";

/** Reste à payer = TTC − avoirs émis − paiements (annulations de paiement déjà retirées). Négatif : à rembourser. */
export function invoiceBalance(i: { totalTtcCents: number; creditedTtcCents: number; paidCents: number }): number {
  return i.totalTtcCents - i.creditedTtcCents - i.paidCents;
}

/**
 * État affiché d'une facture émise. « En retard » reste en ambre à l'écran (jamais de rouge).
 * `fullyCredited` (facture de solde) : « annulée » se juge sur les lignes entièrement créditées, pas sur les montants
 * (un solde peut valoir 0 €, et son avoir est plafonné au net).
 */
export function invoiceState(
  i: { totalTtcCents: number; creditedTtcCents: number; paidCents: number; dueOn: string; fullyCredited?: boolean },
  today: string,
): InvoiceState {
  const balance = invoiceBalance(i);
  const cancelled = i.fullyCredited ?? i.creditedTtcCents >= i.totalTtcCents;
  if (cancelled && i.paidCents === 0) return "ANNULEE_PAR_AVOIR";
  if (balance < 0) return "A_REMBOURSER";
  if (balance === 0) return "PAYEE";
  return today > i.dueOn ? "EN_RETARD" : "A_PAYER";
}
