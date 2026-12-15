import { addDays } from "../dates/local-date.js";

/**
 * Relance d'un dossier incomplet due aujourd'hui (dates locales du territoire) : J+3 puis J+7 après le premier
 * partage du lien. Comme ADR-035, seule l'étape la plus haute atteinte est proposée ; une étape faite ne revient pas.
 */
export function reminderDue(firstSharedOn: string, today: string, stepDone: 0 | 1 | 2): 1 | 2 | null {
  if (today >= addDays(firstSharedOn, 7)) return stepDone < 2 ? 2 : null;
  if (today >= addDays(firstSharedOn, 3)) return stepDone < 1 ? 1 : null;
  return null;
}
