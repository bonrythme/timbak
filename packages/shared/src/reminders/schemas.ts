import { z } from "zod";

/** État d'une relance dans l'historique de la facture (T2.5, ADR-035). */
export const REMINDER_HISTORY_STATUSES = ["A_VALIDER", "ENVOYEE", "ECARTEE", "IGNOREE", "PAS_PARTIE", "NON_CONFIRMEE"] as const;
export type ReminderHistoryStatus = (typeof REMINDER_HISTORY_STATUSES)[number];

export const reminderHistoryItemSchema = z
  .object({
    step: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    status: z.enum(REMINDER_HISTORY_STATUSES),
    at: z.string(),
  })
  .strict();
export type ReminderHistoryItem = z.infer<typeof reminderHistoryItemSchema>;

/** « Ne plus relancer cette facture » / « Reprendre les relances ». */
export const remindersStopRequestSchema = z.object({ stopped: z.boolean() }).strict();

/** Carte d'accueil « relance attend l'email du client » (même sélection que la préparation). */
export const remindersMissingEmailSchema = z
  .object({ items: z.array(z.object({ invoiceId: z.uuid(), number: z.string(), clientId: z.uuid() }).strict()).max(100) })
  .strict();
export type RemindersMissingEmail = z.infer<typeof remindersMissingEmailSchema>;
