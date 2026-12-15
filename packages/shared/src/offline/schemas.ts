import { z } from "zod";
import { quoteDraftInputSchema } from "../quotes/schemas.js";

/**
 * T3.2 (ADR-039) — brouillon de devis envoyé par un appareil : le contenu, son identifiant local
 * (création idempotente), l'heure de la modification (corrigée) et la version du serveur sur laquelle il a été fait.
 */
export const quoteSyncInputSchema = quoteDraftInputSchema
  .extend({
    localDraftId: z.uuid(),
    editedAt: z.iso.datetime(),
    baseEditedAt: z.iso.datetime().nullable(),
  })
  .strict();
export type QuoteSyncInput = z.infer<typeof quoteSyncInputSchema>;
