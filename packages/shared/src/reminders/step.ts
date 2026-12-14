import { TERRITORY_TIMEZONE } from "../dates/local-date.js";
import type { Territory } from "../tax-rates/schemas.js";

export type ReminderStep = 1 | 2 | 3;

/** Jours de retard à partir desquels chaque relance est due (fiche produit : J+3, J+10, J+20). */
export const REMINDER_STEP_DAYS: Readonly<Record<ReminderStep, number>> = Object.freeze({ 1: 3, 2: 10, 3: 20 });
/** Au-delà, plus de relance automatique (ADR-035 : pas de pluie de relances au lancement). */
export const REMINDER_MAX_LATE_DAYS = 60;
/** Heure locale à partir de laquelle le passage prépare les relances du jour. */
export const REMINDER_HOUR = 8;

const dayNumber = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86_400_000;

/**
 * Étape due : la plus haute atteinte (J+3, J+10, J+20), si elle n'est pas déjà consommée. Les étapes dépassées
 * ne sont jamais rattrapées. `today` est la date du jour au fuseau du territoire (ADR-028).
 */
export function reminderStepDue(i: { dueOn: string; today: string; consumed: readonly ReminderStep[] }): ReminderStep | null {
  const late = dayNumber(i.today) - dayNumber(i.dueOn);
  if (late < REMINDER_STEP_DAYS[1] || late > REMINDER_MAX_LATE_DAYS) return null;
  const step: ReminderStep = late >= REMINDER_STEP_DAYS[3] ? 3 : late >= REMINDER_STEP_DAYS[2] ? 2 : 1;
  return i.consumed.includes(step) ? null : step;
}

/** Vrai à partir de 08:00 heure locale du territoire (jusqu'à minuit). */
export function isReminderHour(now: Date, territory: Territory): boolean {
  const h = new Intl.DateTimeFormat("en-GB", { timeZone: TERRITORY_TIMEZONE[territory], hour: "2-digit", hourCycle: "h23" }).format(now);
  return Number(h) >= REMINDER_HOUR;
}
