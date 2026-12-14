import type { InvoiceSeries } from "./constants.js";

/** Numéro lisible : F-2026-0001 (facture) ou A-2026-0001 (avoir), attribué par le serveur à l'émission. */
export function formatInvoiceNumber(series: InvoiceSeries, year: number, seq: number): string {
  if (!Number.isInteger(year) || year < 2000 || year > 2999 || !Number.isInteger(seq) || seq < 1 || seq > 999_999) {
    throw new RangeError(`numéro de facture invalide : ${series}/${year}/${seq}`);
  }
  return `${series}-${year}-${String(seq).padStart(4, "0")}`;
}

/** Forme d'un numéro émis (sert aux schémas d'envoi). */
export const INVOICE_NUMBER_PATTERN = /^[FA]-\d{4}-\d{4,6}$/;
