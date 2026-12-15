import { z } from "zod";
import { WEEK_DAYS } from "../onboarding/company-memory.js";

/*
 * Règles du planning (T4.1, ADR-044) : marge entre deux rendez-vous, délai de prévenance en jours travaillés,
 * interventions en même temps, durée par défaut et pause facultative. Les jours et heures viennent de la Mémoire.
 */
export type WeekDay = (typeof WEEK_DAYS)[number];

export const PLANNING_BUFFER_CHOICES = [0, 15, 30, 45, 60, 90, 120] as const;
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "heure attendue au format HH:MM");

export const planningRulesSchema = z
  .object({
    bufferMinutes: z
      .number()
      .int()
      .refine((n) => (PLANNING_BUFFER_CHOICES as readonly number[]).includes(n), "marge : 0, 15, 30, 45, 60, 90 ou 120 min"),
    noticeDays: z.number().int().min(0).max(14),
    parallelJobs: z.number().int().min(1).max(5),
    defaultDurationMinutes: z.number().int().min(15).max(1440),
    breakStart: time.nullable(),
    breakEnd: time.nullable(),
  })
  .strict()
  .refine((r) => (r.breakStart === null) === (r.breakEnd === null), "pause : début et fin ensemble")
  .refine((r) => r.breakStart === null || r.breakEnd === null || r.breakStart < r.breakEnd, "pause : la fin doit suivre le début");
export type PlanningRules = z.infer<typeof planningRulesSchema>;

export const DEFAULT_PLANNING_RULES: PlanningRules = Object.freeze({
  bufferMinutes: 30,
  noticeDays: 1,
  parallelJobs: 1,
  defaultDurationMinutes: 60,
  breakStart: null,
  breakEnd: null,
});

/** « 08:30 » → 510. */
export function minutesOf(hhmm: string): number {
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}
