import { addDays } from "../dates/local-date.js";
import { INVOICE_LIMITS } from "./constants.js";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const valid = (d: string) => ISO.test(d) && !Number.isNaN(new Date(`${d}T00:00:00Z`).getTime()) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);

/** Date des travaux ou de la vente : jamais après l'émission, jamais plus d'un an avant (contre les fautes de frappe). */
export function operationDateValid(operationDate: string, issuedOn: string): boolean {
  if (!valid(operationDate) || !valid(issuedOn)) return false;
  const oneYearBefore = `${Number(issuedOn.slice(0, 4)) - 1}${issuedOn.slice(4) === "-02-29" ? "-02-28" : issuedOn.slice(4)}`;
  return operationDate <= issuedOn && operationDate >= oneYearBefore;
}

/** Échéance = date d'émission + délai de paiement (0 = à réception, 60 jours au plus). */
export function dueDate(issuedOn: string, paymentDays: number): string {
  if (!Number.isInteger(paymentDays) || paymentDays < 0 || paymentDays > INVOICE_LIMITS.maxPaymentDays) throw new RangeError(`délai de paiement invalide : ${paymentDays}`);
  return addDays(issuedOn, paymentDays);
}
