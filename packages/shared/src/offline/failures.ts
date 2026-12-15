/**
 * T3.2 (ADR-039) — que faire d'un envoi refusé, selon le statut HTTP (0 = pas de réseau / délai dépassé).
 * REESSAYER : plus tard, l'essai compte ; PAUSE : 429, attendre `Retry-After` sans compter d'essai ;
 * DEFINITIF : ne plus envoyer, montrer « Pas envoyé » ; SESSION : 401, arrêter tout et verrouiller.
 */
export type FailureKind = "REESSAYER" | "PAUSE" | "DEFINITIF" | "SESSION";

const DEFINITIVE = new Set([400, 403, 404, 409, 410, 413, 415, 422]);

export function classifyFailure(status: number): FailureKind {
  if (status === 401) return "SESSION";
  if (status === 429) return "PAUSE";
  if (DEFINITIVE.has(status)) return "DEFINITIF";
  // 0, 408, 5xx et tout statut inattendu : réessayé, jamais perdu en silence.
  return "REESSAYER";
}

export const MAX_ATTEMPTS = 20;
export const MAX_OUTBOX = 100;
export const MAX_LOCAL_DRAFTS = 50;
export const LOCK_DAYS = 7;

const FIRST_DELAY_MS = 30_000;
const MAX_DELAY_MS = 300_000;

/** Délai avant l'essai suivant : 30 s, doublé à chaque essai, plafonné à 5 min. `attempt` commence à 1. */
export function retryDelayMs(attempt: number): number {
  const n = Math.max(1, Math.floor(attempt));
  return n >= 5 ? MAX_DELAY_MS : Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** (n - 1));
}
