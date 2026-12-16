import { z } from "zod";
import { companyMemorySchema } from "../onboarding/company-memory.js";
import { planningRulesSchema } from "./rules.js";

/* Échanges de l'écran « Mon planning » (T4.1, ADR-044). L'adresse d'un agenda entre une fois et ne ressort jamais. */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const planningSettingsSchema = z
  .object({
    rules: planningRulesSchema,
    workDays: companyMemorySchema.shape.workDays,
    workHours: companyMemorySchema.shape.workHours,
  })
  .strict();
export type PlanningSettings = z.infer<typeof planningSettingsSchema>;

export const planningWeekQuerySchema = z.object({ start: z.iso.date() }).strict();

export const calendarAddSchema = z
  .object({
    url: z.string().min(1).max(2048),
    label: z.string().trim().min(1).max(40).nullable().optional(),
  })
  .strict();

const range = z.object({ start: z.string(), end: z.string() }).strict();
export const planningWeekSchema = z
  .object({
    days: z.array(
      z
        .object({
          date: isoDate,
          missions: z.array(z.object({ id: z.string(), title: z.string(), clientName: z.string().nullable(), start: z.string(), end: z.string(), allDay: z.boolean(), done: z.boolean() }).strict()),
          busy: z.array(range),
          free: z.array(range),
        })
        .strict(),
    ),
    nextFree: range.nullable(),
    needsHours: z.boolean(),
    agendaStale: z.object({ label: z.string(), since: z.string() }).strict().nullable(),
    /** Fuseau du territoire (« Europe/Paris », « Indian/Reunion ») : les heures s'affichent à l'heure de l'entreprise. */
    timeZone: z.string(),
  })
  .strict();
export type PlanningWeek = z.infer<typeof planningWeekSchema>;

export const CALENDAR_ERRORS = ["INJOIGNABLE", "TROP_GROS", "PAS_UN_AGENDA", "ADRESSE_REFUSEE", "TROP_LENT", "ILLISIBLE", "CLE"] as const;
export const calendarSourceViewSchema = z
  .object({
    id: z.string(),
    kind: z.enum(["GOOGLE", "OUTLOOK"]),
    label: z.string(),
    createdAt: z.string(),
    lastOkAt: z.string().nullable(),
    refreshedAt: z.string().nullable(),
    lastError: z.enum(CALENDAR_ERRORS).nullable(),
    truncated: z.boolean(),
  })
  .strict();
export type CalendarSourceView = z.infer<typeof calendarSourceViewSchema>;

export const agendaFeedViewSchema = z.object({ url: z.string().nullable(), active: z.boolean(), available: z.boolean(), showTitles: z.boolean() }).strict();
export type AgendaFeedView = z.infer<typeof agendaFeedViewSchema>;
