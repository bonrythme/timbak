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
  })
  .strict();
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
  })
  .strict();
export type FieldMissionDTO = z.infer<typeof fieldMissionSchema>;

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
