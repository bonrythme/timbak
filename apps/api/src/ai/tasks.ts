import { dictationResultSchema, emailSubjectSchema, MAX_STEPS, STOCK_UNITS, type ToolName } from "@timbak/shared";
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

/**
 * Dictée d'un devis (T2.2 étape 2, ADR-027) : facultative, aucun outil, une seule réponse. L'assistant ne voit
 * aucun prix et n'en écrit aucun : il relie ce qui a été dit aux articles du catalogue ; le code fait le reste.
 */
export const QUOTE_DICTATION: AiTask = Object.freeze({
  name: "devis_dictee",
  essential: false,
  instructions:
    `Tu prépares un brouillon de devis à partir de ce que le dirigeant a dicté. Tu ne calcules rien et tu n'écris aucun prix. ` +
    `Le catalogue de l'entreprise est donné plus bas, une ligne par article : identifiant | nom | unité. ` +
    `Pour chaque chose à facturer, donne une ligne : catalogItemId = l'identifiant exact de l'article du catalogue qui correspond, ` +
    `ou null si aucun ne correspond ; label = le nom de l'article, ou ce qui a été dit si aucun ne correspond ; ` +
    `qty = la quantité dite, en chiffres (ex. « 2,5 »), « 1 » si rien n'est dit ; unit = l'unité de l'article, ou parmi ${STOCK_UNITS.join(", ")}. ` +
    `Donne aussi, s'ils sont dits : clientName (le nom du client tel qu'entendu), site (le lieu des travaux ou de la livraison), note. ` +
    `N'invente rien : ce qui n'est pas dit est omis. Réponds directement par la réponse finale.`,
  allowedTools: Object.freeze([] as const),
  finalSchema: z.toJSONSchema(dictationResultSchema),
  finalZod: dictationResultSchema,
  maxTokens: 4000,
});

/** Lecture d'un relevé bancaire PDF (T2.4 étape 2, ADR-031) : facultative (CSV et OFX restent possibles sans l'assistant). */
export const BANK_STATEMENT_IMPORT = Object.freeze({ name: "releve_import", essential: false });
