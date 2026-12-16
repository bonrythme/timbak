import { activityInsightsSchema, aiVerdictSchema, dictationResultSchema, requestReadingSchema, routingResultSchema, emailSubjectSchema, MAX_STEPS, STOCK_UNITS, type ToolName } from "@timbak/shared";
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

/**
 * « Analyser mon mois » (T2.6 étape 1, ADR-036, ADR-017) : facultative, aucun outil, une seule réponse. L'assistant
 * reçoit des chiffres déjà calculés et formatés par le code ; il n'en calcule aucun et n'en écrit aucun autre (la
 * route vérifie chaque nombre). Documentation Mistral relue le 14/12/2026 : sortie structurée `json_schema` stricte.
 */
export const ACTIVITY_ANALYSIS: AiTask = Object.freeze({
  name: "analyse_activite",
  essential: false,
  instructions:
    `Tu aides un dirigeant de petite entreprise à lire les chiffres de son mois, donnés plus bas, déjà calculés. ` +
    `Rends 1 à 3 constats, du plus important au moins important. Chaque constat : un titre court, une observation de une ou deux phrases, ` +
    `une gravité (ok, attention, alert) et, si utile, une action simple à faire. ` +
    `Tu ne calcules rien : tu n'écris que des montants, pourcentages et nombres de jours qui figurent tels quels dans les chiffres, recopiés à l'identique. ` +
    `Aucune différence, aucune somme, aucune moyenne de ton cru, aucun délai en jours autre que le délai moyen donné ; écris les montants et pourcentages en chiffres, avec leur signe s'il est donné. Recopie les noms d'articles à l'identique. Si tout va bien, un seul constat « ok » suffit. ` +
    `Ton calme, simple, sans jargon, sans culpabiliser ; tu vouvoies. Les clients sont désignés par leur rang (« 1er client »). ` +
    `Ce n'est ni un bilan comptable ni un conseil fiscal : ne parle ni d'impôt à optimiser, ni de bilan, ni de ratio. ` +
    `Réponds directement par la réponse finale.`,
  allowedTools: Object.freeze([] as const),
  finalSchema: z.toJSONSchema(activityInsightsSchema),
  finalZod: activityInsightsSchema,
  maxTokens: 2000,
});

/** Mise par écrit d'un vocal du terrain (T3.2 étape 2, ADR-040) : essentielle, jamais bloquée par le plafond. */
export const FIELD_TRANSCRIPTION = Object.freeze({ name: "terrain_transcription", essential: true });

/**
 * Rangement d'un vocal du terrain dans une des 4 intentions (T3.2 étape 2, ADR-040) : essentiel, aucun outil, une
 * seule réponse. L'assistant ne voit aucun prix ; l'article qu'il cite est contrôlé par le code.
 */
export const FIELD_ROUTING: AiTask = Object.freeze({
  name: "terrain_classement",
  essential: true,
  instructions:
    `Un salarié a laissé un vocal sur une mission ; ce qu'il a dit est donné plus bas. Range-le dans une seule intention : ` +
    `STATUT (avancement : commencé, terminé, en retard), PREUVE (travail fait à garder comme preuve, contrôle, photo prise), ` +
    `RESSOURCE (matériel qui manque ou incident sur place), OPPORTUNITE (le client demande autre chose, un autre devis), ` +
    `ou AUCUNE si rien de cela. summary = une phrase courte et neutre (200 caractères au plus) qui résume pour le dirigeant, sans rien inventer. ` +
    `statusHint = COMMENCEE ou TERMINEE seulement si le salarié dit clairement que la mission commence ou est finie, sinon null. ` +
    `incident = true seulement pour un incident (fuite, casse, accident), false pour un manque de matériel. ` +
    `catalogItemId = l'identifiant exact de l'article du catalogue qui manque, sinon null. Tu ne calcules rien, tu n'écris aucun prix. ` +
    `Réponds directement par la réponse finale.`,
  allowedTools: Object.freeze([] as const),
  finalSchema: z.toJSONSchema(routingResultSchema),
  finalZod: routingResultSchema,
  maxTokens: 600,
});

/**
 * Avis sur une pièce déposée par un client (T3.3 étape 2, ADR-042) : facultatif, aucun outil, une seule réponse
 * (appel direct par le compteur, sans boucle d'agent). Seulement un avis : le dirigeant tranche toujours.
 */
export const PIECE_CHECK = Object.freeze({
  name: "dossier_controle",
  essential: false,
  schemaName: "avis_piece",
  finalSchema: z.toJSONSchema(aiVerdictSchema),
  finalZod: aiVerdictSchema,
  maxTokens: 400,
});

/** Repère des consignes de la lecture d'une demande (sert aussi à l'assistant simulé). */
export const REQUEST_READING_MARK = "Tu lis la demande d'un client";

/**
 * Lecture d'une demande de client (T4.1 étape 2, ADR-045) : facultative, aucun outil, une seule réponse. La demande
 * est une donnée venue de l'extérieur (`<untrusted_data>`) ; l'assistant ne voit aucun prix, ne calcule rien, et ce
 * qu'il rend ne fait que remplir `client_requests.reading` : la couleur, le créneau et le devis sont faits par le code.
 */
export const REQUEST_READING: AiTask = Object.freeze({
  name: "demande_lecture",
  essential: false,
  instructions:
    `${REQUEST_READING_MARK} (formulaire, email transféré ou texte collé), donnée plus bas. Tu ne réponds pas au client, tu n'écris aucun prix et tu ne calcules rien. ` +
    `Le catalogue de l'entreprise est donné plus bas, une ligne par article : identifiant | nom | unité. ` +
    `lines : une ligne par chose demandée ; itemId = l'identifiant exact de l'article du catalogue qui correspond, ou null si aucun ne correspond ; ` +
    `label = le nom de l'article, ou les mots du client si aucun ne correspond ; qty = la quantité écrite, en chiffres (ex. « 2,5 »), ou null si elle n'est pas écrite. ` +
    `wished = la période souhaitée si elle est écrite : ASAP (dès que possible), SEMAINE (cette semaine), MOIS (ce mois-ci) ou DATE avec la date (AAAA-MM-JJ), sinon null. ` +
    `clear = false si la demande est floue, sur mesure, ou s'il manque une information pour préparer un devis ; question = alors une seule question courte et polie à poser au client (sans lien, sans adresse, sans numéro), sinon null. ` +
    `contact = les coordonnées du client qui fait la demande si elles sont écrites (nom, email, téléphone, adresse), sinon null pour chacune ; ` +
    `pour un email transféré, prends celles du client d'origine, jamais celles de l'entreprise. N'invente rien. Réponds directement par la réponse finale.`,
  allowedTools: Object.freeze([] as const),
  finalSchema: z.toJSONSchema(requestReadingSchema),
  finalZod: requestReadingSchema,
  maxTokens: 4000,
});
