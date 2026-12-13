import { emailSubjectSchema, MAX_STEPS, type ToolName } from "@timbak/shared";
import { z } from "zod";

/**
 * Une tâche de l'assistant (T1.3, ADR-023) : ses consignes, la liste fermée des outils qu'elle peut utiliser,
 * le format imposé de sa réponse finale, et si elle est essentielle (jamais bloquée par le budget).
 */
export interface AiTask {
  /** ≤ 40 caractères : sert de `source` (`ia:<nom>`) et de libellé du compteur. */
  name: string;
  essential: boolean;
  instructions: string;
  allowedTools: readonly ToolName[];
  finalSchema: object;
  finalZod: z.ZodType;
  maxTokens: number;
}

const demoFinal = z.object({ resume: emailSubjectSchema }).strict();

/** Tâche de démonstration (tests et `pnpm dev:ia`) : préparer un brouillon d'email, jamais l'envoyer. Facultative. */
export const DEMO_DRAFT_EMAIL: AiTask = Object.freeze({
  name: "demo_brouillon_email",
  essential: false,
  instructions:
    `Tu prépares, pour le dirigeant, un brouillon d'email à partir de la demande reçue. Tu n'envoies rien : le dirigeant relira et validera. ` +
    `Tu peux utiliser l'outil create_draft_email une seule fois, puis tu rends un court résumé. Au plus ${MAX_STEPS} étapes.`,
  allowedTools: Object.freeze(["create_draft_email"] as const),
  finalSchema: z.toJSONSchema(demoFinal),
  finalZod: demoFinal,
  maxTokens: 1024,
});

/** Import d'anciennes factures dans la Mémoire (ADR-024) : facultatif (les 3 questions restent disponibles). */
export const MEMORY_IMPORT = Object.freeze({ name: "memoire_import", essential: false });
