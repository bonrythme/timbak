import { z } from "zod";
import { suggestionSchema, transcriptSchema } from "./routing.js";
import { MAX_PLACE_LENGTH, MAX_STEP_LENGTH, MAX_MISSION_STEPS, MAX_TITLE_LENGTH } from "./from-quote.js";
import { FIELD_REPORT_KINDS } from "./reports.js";
import { MISSION_STATUSES } from "./status.js";

/*
 * T3.1 (ADR-038) — entrées et réponses des routes Missions. Le salarié (FIELD) reçoit `fieldMissionSchema`, strict :
 * ni client, ni devis, ni montant, ni collègues. Le dirigeant reçoit `adminMissionSchema`.
 */
const oneLine = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]*$/u);
const multiLine = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]*(?:\n[^\p{Cc}]*)*$/u);
const status = z.enum(MISSION_STATUSES);
const isoDate = z.iso.date();
const kind = z.enum(FIELD_REPORT_KINDS);

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "heure attendue au format HH:MM");
/** Durée d'une mission avec heure (T4.1) : 15 min à 24 h. */
export const MISSION_DURATION = { min: 15, max: 1440 } as const;
/** Mission à la journée sur plusieurs jours : 60 jours au plus après la date. */
export const MAX_MISSION_SPAN_DAYS = 60;

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export const missionInputSchema = z
  .object({
    title: oneLine(MAX_TITLE_LENGTH),
    clientId: z.uuid().nullable().optional(),
    quoteId: z.uuid().nullable().optional(),
    place: multiLine(MAX_PLACE_LENGTH).nullable().optional(),
    contactName: oneLine(80).nullable().optional(),
    contactPhone: oneLine(20).nullable().optional(),
    scheduledOn: isoDate.nullable().optional(),
    steps: z.array(oneLine(MAX_STEP_LENGTH)).max(MAX_MISSION_STEPS),
    instructions: multiLine(1000).nullable().optional(),
    assignees: z.array(z.uuid()).max(50).optional(),
    /**
     * Heure locale de début (T4.1), au fuseau du territoire de l'entreprise : le serveur en déduit l'instant, l'écran
     * n'envoie jamais d'instant. Absente lors d'une modification : l'heure déjà posée est gardée ; `null` la retire.
     */
    startTime: hhmm.nullable().optional(),
    durationMinutes: z.number().int().min(MISSION_DURATION.min).max(MISSION_DURATION.max).nullable().optional(),
    endsOn: isoDate.nullable().optional(),
  })
  .strict()
  .superRefine((m, ctx) => {
    if (m.startTime && !m.scheduledOn) ctx.addIssue({ code: "custom", path: ["startTime"], message: "heure sans date" });
    if (m.durationMinutes != null && !m.startTime) ctx.addIssue({ code: "custom", path: ["durationMinutes"], message: "durée sans heure" });
    if (m.endsOn) {
      if (!m.scheduledOn) ctx.addIssue({ code: "custom", path: ["endsOn"], message: "dernier jour sans date" });
      else if (m.endsOn < m.scheduledOn || daysBetween(m.scheduledOn, m.endsOn) > MAX_MISSION_SPAN_DAYS) ctx.addIssue({ code: "custom", path: ["endsOn"], message: "dernier jour hors limites" });
      if (m.startTime) ctx.addIssue({ code: "custom", path: ["endsOn"], message: "dernier jour avec une heure" });
    }
  });
export type MissionInput = z.infer<typeof missionInputSchema>;

export const statusChangeSchema = z.object({ to: status }).strict();
export const assigneesSchema = z.object({ userIds: z.array(z.uuid()).max(50) }).strict();

export const fieldReportSchema = z
  .object({
    id: z.uuid(),
    kind,
    capturedAt: z.string(),
    durationMs: z.number().int().nullable(),
    receivedAt: z.string(),
    purged: z.boolean(),
  })
  .strict();
export type FieldReportDTO = z.infer<typeof fieldReportSchema>;

export const FIELD_MISSION_KEYS = [
  "id",
  "label",
  "title",
  "status",
  "scheduledOn",
  "place",
  "contactName",
  "contactPhone",
  "steps",
  "instructions",
  "myReports",
  "startsAt",
  "durationMinutes",
  "endsOn",
] as const;

export const fieldMissionSchema = z
  .object({
    id: z.uuid(),
    label: z.string(),
    title: z.string(),
    status,
    scheduledOn: isoDate.nullable(),
    place: z.string().nullable(),
    contactName: z.string().nullable(),
    contactPhone: z.string().nullable(),
    steps: z.array(z.string()),
    instructions: z.string().nullable(),
    myReports: z.array(fieldReportSchema),
    /** T4.1 : instant de début (le téléphone l'affiche à son heure locale), durée, dernier jour. */
    startsAt: z.string().nullable(),
    durationMinutes: z.number().int().nullable(),
    endsOn: isoDate.nullable(),
  })
  .strict();
export type FieldMissionDTO = z.infer<typeof fieldMissionSchema>;

/**
 * Mission relue du cache du téléphone (ajustement 4 de Nicolas) : une copie gardée avant T4.1 n'a ni heure, ni durée,
 * ni dernier jour ; elle reste lisible (valeurs vides). Toute autre forme est refusée (`null`).
 */
export function fieldMissionFromCache(v: unknown): FieldMissionDTO | null {
  if (typeof v !== "object" || v === null) return null;
  const r = fieldMissionSchema.safeParse({ startsAt: null, durationMinutes: null, endsOn: null, ...v });
  return r.success ? r.data : null;
}

/** Remontée vue par le dirigeant : avec l'auteur. */
export const adminReportSchema = fieldReportSchema
  .extend({
    authorId: z.uuid(),
    authorName: z.string(),
    /** T3.2 étape 2 : vocal mis par écrit et sa proposition, pour le dirigeant seulement (jamais dans `fieldReportSchema`). */
    transcript: transcriptSchema.nullable(),
    suggestion: suggestionSchema.nullable(),
  })
  .strict();
export type AdminReportDTO = z.infer<typeof adminReportSchema>;

export const adminMissionSchema = z
  .object({
    id: z.uuid(),
    title: z.string(),
    status,
    clientId: z.uuid().nullable(),
    clientName: z.string().nullable(),
    quoteId: z.uuid().nullable(),
    quoteNumber: z.string().nullable(),
    place: z.string().nullable(),
    contactName: z.string().nullable(),
    contactPhone: z.string().nullable(),
    scheduledOn: isoDate.nullable(),
    /** T4.1 : instant de début, heure locale « HH:MM » (fuseau du territoire), durée, dernier jour. */
    startsAt: z.string().nullable(),
    startTime: z.string().nullable(),
    durationMinutes: z.number().int().nullable(),
    endsOn: isoDate.nullable(),
    steps: z.array(z.string()),
    instructions: z.string().nullable(),
    startedAt: z.string().nullable(),
    closedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    assignees: z.array(z.object({ id: z.uuid(), name: z.string() }).strict()),
    reportCount: z.number().int(),
    /** T3.2 étape 2 : au moins une proposition à valider (mention ambre « À regarder », sans chiffre). */
    toReview: z.boolean(),
  })
  .strict();
export type AdminMissionDTO = z.infer<typeof adminMissionSchema>;
