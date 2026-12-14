import { QUOTE_LIMITS } from "./limits.js";

const PARIS = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" });

/** Date du calendrier à Paris (`AAAA-MM-JJ`) pour un instant donné. */
export function parisDate(at: Date): string {
  return PARIS.format(at);
}

/** Dernier jour de validité = date de signature (Paris) + N jours. */
export function validUntil(signedOn: string, days: number): string {
  if (!Number.isInteger(days) || days < QUOTE_LIMITS.minValidityDays || days > QUOTE_LIMITS.maxValidityDays) throw new RangeError(`durée de validité invalide : ${days}`);
  const d = new Date(`${signedOn}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new RangeError(`date invalide : ${signedOn}`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Expiré le lendemain du dernier jour de validité. */
export function isExpired(validUntilDate: string, today: string): boolean {
  return today > validUntilDate;
}
