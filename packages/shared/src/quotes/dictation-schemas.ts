import { z } from "zod";
import { STOCK_UNITS } from "../stock/units.js";

/** Bornes de la dictée d'un devis (T2.2 étape 2, ADR-027). */
export const DICTATION_LIMITS = Object.freeze({ maxTextChars: 2_000, maxLines: 50, maxCatalogItems: 1_000 });

/**
 * Réponse imposée à l'assistant pour une dictée. Aucun prix : l'assistant ne voit ni ne produit de montant.
 * `qty` est un texte décimal (« 2,5 ») converti par le code.
 */
export const dictationResultSchema = z
  .object({
    clientName: z.string().trim().min(1).max(200).optional(),
    site: z.string().trim().min(1).max(300).optional(),
    note: z.string().trim().min(1).max(1_000).optional(),
    lines: z
      .array(
        z
          .object({
            catalogItemId: z.uuid().nullable(),
            label: z.string().trim().min(1).max(200),
            qty: z.string().regex(/^\d{1,6}([.,]\d{1,3})?$/),
            unit: z.enum(STOCK_UNITS),
          })
          .strict(),
      )
      .max(DICTATION_LIMITS.maxLines),
  })
  .strict();
export type DictationResult = z.infer<typeof dictationResultSchema>;

/** `suggestionId` : carte « Opportunité » d'une mission à passer à « Faite » quand le brouillon est créé (suivi T3.2). */
export const dictationTextRequestSchema = z.object({ text: z.string().trim().min(1).max(DICTATION_LIMITS.maxTextChars), suggestionId: z.uuid().optional() }).strict();
/** Dictée audio (corps brut) : l'identifiant de la carte passe en paramètre de requête. */
export const dictationAudioQuerySchema = z.object({ suggestionId: z.uuid().optional() }).strict();

export const dictationResponseSchema = z
  .object({
    quoteId: z.uuid(),
    heard: z.string(),
    unmatchedLines: z.number().int().min(0),
    clientHeard: z.string().nullable(),
  })
  .strict();
export type DictationResponse = z.infer<typeof dictationResponseSchema>;
