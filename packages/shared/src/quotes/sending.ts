import { z } from "zod";
import { emailSubjectSchema, emailTextSchema } from "../actions/schemas.js";

/** Envoi d'un devis signé au client (T2.2 étape 2, ADR-027). */
export const quoteEmailRequestSchema = z
  .object({
    to: z.email().max(254),
    // eslint-disable-next-line no-control-regex
    toName: z.string().trim().max(100).refine((v) => !/[\u0000-\u001f\u007f]/.test(v), "caractère interdit").optional(),
    subject: emailSubjectSchema,
    text: emailTextSchema,
    /** Enregistrer l'adresse sur la fiche du client. */
    saveEmailOnClient: z.boolean(),
  })
  .strict();
export type QuoteEmailRequest = z.infer<typeof quoteEmailRequestSchema>;

export const quoteEmailResponseSchema = z.object({ actionId: z.uuid(), payloadSha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
export type QuoteEmailResponse = z.infer<typeof quoteEmailResponseSchema>;

/** Ce que l'écran « Envoyer le devis » affiche avant toute modification. */
export const quoteEmailDraftSchema = z
  .object({
    quoteNumber: z.string(),
    to: z.string(),
    toName: z.string().nullable(),
    subject: z.string(),
    text: z.string(),
    totalTtcCents: z.number().int().min(0),
    attachmentName: z.string(),
  })
  .strict();
export type QuoteEmailDraft = z.infer<typeof quoteEmailDraftSchema>;

export const lastEmailSchema = z.object({ to: z.string(), at: z.string() }).strict();
export type LastEmail = z.infer<typeof lastEmailSchema>;
