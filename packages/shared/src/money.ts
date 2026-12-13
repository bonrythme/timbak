import { z } from "zod";

/**
 * Montant en centimes d'euro : toujours un entier (CLAUDE.md, règle 3).
 * Les montants négatifs sont permis pour les avoirs.
 */
export const centimesSchema = z.number().int();

export function assertCentimes(value: number): asserts value is number {
  if (!Number.isSafeInteger(value)) {
    throw new TypeError(`Montant invalide : ${value} n'est pas un nombre entier de centimes.`);
  }
}
