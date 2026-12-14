import { isExpired } from "./validity.js";

/** Statuts enregistrés. « Expiré » n'est jamais enregistré : il se calcule à la lecture. */
export const QUOTE_STATUSES = ["BROUILLON", "SIGNE", "ACCEPTE", "REFUSE", "REMPLACE", "ANNULE"] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

export const QUOTE_DISPLAY_STATES = ["BROUILLON", "EN_ATTENTE", "EXPIRE", "ACCEPTE", "REFUSE", "REMPLACE", "ANNULE"] as const;
export type QuoteDisplayState = (typeof QUOTE_DISPLAY_STATES)[number];

/** Seules transitions permises ; la base applique la même table (déclencheur `quotes_freeze`, test qui compare). */
export const QUOTE_TRANSITIONS: Readonly<Record<QuoteStatus, readonly QuoteStatus[]>> = Object.freeze({
  BROUILLON: ["SIGNE"],
  SIGNE: ["ACCEPTE", "REFUSE", "REMPLACE"],
  ACCEPTE: ["ANNULE"],
  REFUSE: [],
  REMPLACE: [],
  ANNULE: [],
});

export function canQuoteTransition(from: QuoteStatus, to: QuoteStatus): boolean {
  return QUOTE_TRANSITIONS[from].includes(to);
}

/** État montré à l'écran. `today` : date du jour à Paris (`AAAA-MM-JJ`). */
export function displayState(status: QuoteStatus, validUntil: string | null, today: string): QuoteDisplayState {
  if (status === "SIGNE") return validUntil !== null && isExpired(validUntil, today) ? "EXPIRE" : "EN_ATTENTE";
  return status;
}
