import type { Territory } from "../tax-rates/schemas.js";

const OVERSEAS: Record<string, Territory> = { "971": "GUADELOUPE", "972": "MARTINIQUE", "973": "GUYANE", "974": "REUNION", "976": "MAYOTTE" };

/**
 * Territoire suggéré d'après le code postal, toujours à confirmer par le dirigeant (choix de Nicolas, 13/12).
 * Les autres codes 97x/98x (collectivités d'outre-mer) ne donnent aucune suggestion.
 */
export function suggestTerritory(postalCode: string): Territory | null {
  if (!/^\d{5}$/.test(postalCode)) return null;
  const prefix = postalCode.slice(0, 3);
  if (postalCode.startsWith("97") || postalCode.startsWith("98")) return OVERSEAS[prefix] ?? null;
  return "FR_METRO";
}

/** Corse : rattachée à la métropole, mais ses taux propres ne sont pas encore gérés (T0.3). */
export function isCorsica(postalCode: string): boolean {
  return /^20\d{3}$/.test(postalCode);
}
