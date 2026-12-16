import { addDays, localDate } from "../dates/local-date.js";
import type { WeekDay } from "../planning/rules.js";
import { localMinutes, weekDayOf, zonedToUtc } from "../planning/time.js";
import type { Territory } from "../tax-rates/schemas.js";

/*
 * Horloge du briefing (07 h 30) et du radar (16 h 30), à l'heure locale du territoire (T4.2, ADR-046). Jours travaillés
 * de la Mémoire ; non renseignés → lundi à vendredi.
 */
export const BRIEFING_MINUTES = 7 * 60 + 30;
export const RADAR_MINUTES = 16 * 60 + 30;
const DEFAULT_WORK_DAYS: readonly WeekDay[] = ["MON", "TUE", "WED", "THU", "FRI"];

export interface HeartbeatMoment {
  /** Jour local (`AAAA-MM-JJ`). */
  today: string;
  workingDay: boolean;
  /** Jour travaillé et 07 h 30 passées. */
  briefing: boolean;
  /** Jour travaillé et 16 h 30 passées. */
  radar: boolean;
  /** Prochain 07 h 30 ou 16 h 30 d'un jour travaillé (minuterie de l'écran). */
  nextBoundary: Date | null;
}

export function heartbeatMoment(now: Date, territory: Territory, workDays: readonly WeekDay[]): HeartbeatMoment {
  const days = workDays.length > 0 ? workDays : DEFAULT_WORK_DAYS;
  const works = (date: string) => days.includes(weekDayOf(date));
  const today = localDate(now, territory);
  const minutes = localMinutes(now, territory);
  const workingDay = works(today);
  let nextBoundary: Date | null = null;
  if (workingDay && minutes < BRIEFING_MINUTES) nextBoundary = zonedToUtc(today, BRIEFING_MINUTES, territory);
  else if (workingDay && minutes < RADAR_MINUTES) nextBoundary = zonedToUtc(today, RADAR_MINUTES, territory);
  else
    for (let i = 1; i <= 7; i++) {
      const d = addDays(today, i);
      if (works(d)) {
        nextBoundary = zonedToUtc(d, BRIEFING_MINUTES, territory);
        break;
      }
    }
  return { today, workingDay, briefing: workingDay && minutes >= BRIEFING_MINUTES, radar: workingDay && minutes >= RADAR_MINUTES, nextBoundary };
}
