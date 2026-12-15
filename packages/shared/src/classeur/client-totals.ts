import { invoiceBalance, invoiceState } from "../invoices/balance.js";

/*
 * Totaux de la fiche client (Classeur, ADR-043), mêmes règles que « Mes factures » (ADR-028/029) : `invoiceBalance` et
 * `invoiceState`. Une facture de solde est déjà nette de ses acomptes : chaque pièce émise compte une fois.
 */
export interface ClientInvoiceFact {
  kind: "FACTURE" | "ACOMPTE" | "AVOIR";
  /** Date d'émission (date locale du territoire). */
  issuedOn: string;
  totalTtcCents: number;
  creditedTtcCents: number;
  paidCents: number;
  dueOn: string;
  fullyCredited?: boolean;
}

export interface ClientTotals {
  /** TTC émis dans l'année civile, avoirs de l'année déduits. */
  invoicedCents: number;
  /** Reste à payer des factures « à payer » ou « en retard » (toutes années). */
  dueCents: number;
  dueCount: number;
}

export function clientTotals(docs: readonly ClientInvoiceFact[], at: { year: number; today: string }): ClientTotals {
  const y = `${at.year}-`;
  let invoicedCents = 0;
  let dueCents = 0;
  let dueCount = 0;
  for (const d of docs) {
    if (d.issuedOn.startsWith(y)) invoicedCents += d.kind === "AVOIR" ? -d.totalTtcCents : d.totalTtcCents;
    if (d.kind === "AVOIR") continue;
    const state = invoiceState({ totalTtcCents: d.totalTtcCents, creditedTtcCents: d.creditedTtcCents, paidCents: d.paidCents, dueOn: d.dueOn, ...(d.fullyCredited === undefined ? {} : { fullyCredited: d.fullyCredited }) }, at.today);
    if (state === "A_PAYER" || state === "EN_RETARD") {
      dueCents += invoiceBalance(d);
      dueCount++;
    }
  }
  return { invoicedCents, dueCents, dueCount };
}
