import { z } from "zod";
import { canChangeMissionStatus, OPEN_MISSION_STATUSES, type MissionStatus } from "./status.js";

/*
 * Routeur des remontées terrain (T3.2 étape 2, CLAUDE.md § 6, ADR-040). Un vocal mis par écrit est rangé dans une des
 * 4 intentions, et seulement 4 ; le dirigeant voit une carte à valider. Le code décide de tout ce qui compte : quel
 * article (identifiant contrôlé), quel bouton, quel changement de statut. Le modèle ne voit aucun prix.
 */

export const SUGGESTION_INTENTS = ["STATUT", "PREUVE", "RESSOURCE", "OPPORTUNITE"] as const;
export type SuggestionIntent = (typeof SUGGESTION_INTENTS)[number];
export const SUGGESTION_STATES = ["PROPOSEE", "FAITE", "ECARTEE"] as const;
export type SuggestionState = (typeof SUGGESTION_STATES)[number];
export type StatusHint = "COMMENCEE" | "TERMINEE";

export const MAX_FIELD_AI_ATTEMPTS = 3;
/** Délai avant le 2e, puis le 3e essai (et la marge du 3e) : 1 min, 5 min, 30 min. */
export const TRANSCRIBE_RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000] as const;
/** Une prise « en cours » depuis plus longtemps est reprise (worker arrêté au milieu). */
export const FIELD_AI_CLAIM_STALE_MS = 10 * 60_000;
export const VOCAL_RETENTION_DAYS = 90;
export const SWEEP_WINDOW_DAYS = 7;
export const SUMMARY_MAX = 200;

/** Réponse imposée au modèle (sortie structurée stricte : tous les champs requis, valeurs nulles plutôt qu'absentes). */
export const routingResultSchema = z
  .object({
    intent: z.enum([...SUGGESTION_INTENTS, "AUCUNE"]),
    summary: z.string().min(1).max(SUMMARY_MAX),
    statusHint: z.enum(["COMMENCEE", "TERMINEE"]).nullable(),
    incident: z.boolean(),
    catalogItemId: z.string().max(64).nullable(),
  })
  .strict();
export type RoutingResult = z.infer<typeof routingResultSchema>;

export interface NewSuggestion {
  intent: SuggestionIntent;
  summary: string;
  statusHint: StatusHint | null;
  incident: boolean;
  catalogItemId: string | null;
}

/** Contexte de confiance (écrit par le dirigeant) : métier, mission, étapes, catalogue. Jamais aucun prix. */
export function routingContext(input: {
  tradeLabel: string;
  missionTitle: string;
  steps: readonly string[];
  catalog: readonly { id: string; label: string; unit: string }[];
}): string {
  const steps = input.steps.length ? input.steps.map((s) => `- ${s}`).join("\n") : "(aucune)";
  const catalog = input.catalog.map((c) => `${c.id} | ${c.label} | ${c.unit}`).join("\n") || "(vide)";
  return `Type de mission : ${input.tradeLabel}\nMission : ${input.missionTitle}\nÉtapes prévues :\n${steps}\nCatalogue (identifiant | nom | unité) :\n${catalog}`;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const cleanSummary = (s: string) => s.replace(CONTROL, "").replace(/\s+/g, " ").trim().slice(0, SUMMARY_MAX).trim();

/** Réponse du modèle → proposition à enregistrer, ou `null` (rien à proposer). L'article est contrôlé par le code. */
export function suggestionFromRouting(r: RoutingResult, catalog: readonly { id: string; archived: boolean }[]): NewSuggestion | null {
  if (r.intent === "AUCUNE") return null;
  const summary = cleanSummary(r.summary);
  if (!summary) return null;
  const known = r.intent === "RESSOURCE" && r.catalogItemId ? catalog.find((c) => c.id === r.catalogItemId && !c.archived) : undefined;
  return {
    intent: r.intent,
    summary,
    statusHint: r.intent === "STATUT" ? r.statusHint : null,
    incident: r.intent === "RESSOURCE" ? r.incident : false,
    catalogItemId: known?.id ?? null,
  };
}

export const suggestionSchema = z
  .object({
    id: z.uuid(),
    intent: z.enum(SUGGESTION_INTENTS),
    summary: z.string(),
    statusHint: z.enum(["COMMENCEE", "TERMINEE"]).nullable(),
    incident: z.boolean(),
    catalogItemId: z.uuid().nullable(),
    catalogItemLabel: z.string().nullable(),
    state: z.enum(SUGGESTION_STATES),
  })
  .strict();
export type SuggestionDTO = z.infer<typeof suggestionSchema>;

/** Ce que le dirigeant voit du vocal mis par écrit (« A_FAIRE » et « EN_COURS » sont la même attente pour lui). */
export const transcriptSchema = z
  .object({
    status: z.enum(["EN_ATTENTE", "FAITE", "ECHEC"]),
    text: z.string().nullable(),
    canRetry: z.boolean(),
  })
  .strict();
export type TranscriptDTO = z.infer<typeof transcriptSchema>;

export type CardPrimary = "MARQUER_COMMENCEE" | "MARQUER_TERMINEE" | "C_EST_NOTE" | "VOIR_ARTICLE" | "PREPARER_DEVIS";

/** Carte d'une proposition : un seul bouton principal (plus « Écarter »). Statut seulement sur une mission ouverte. */
export function suggestionCard(s: SuggestionDTO, m: { status: MissionStatus }): { tone: "neutre" | "ambre"; title: string; primary: CardPrimary } {
  switch (s.intent) {
    case "STATUT": {
      const to = s.statusHint;
      const possible = to !== null && OPEN_MISSION_STATUSES.includes(m.status) && canChangeMissionStatus(m.status, to);
      return { tone: "neutre", title: s.summary, primary: possible ? (to === "TERMINEE" ? "MARQUER_TERMINEE" : "MARQUER_COMMENCEE") : "C_EST_NOTE" };
    }
    case "PREUVE":
      return { tone: "neutre", title: s.summary, primary: "C_EST_NOTE" };
    case "RESSOURCE":
      if (s.incident) return { tone: "ambre", title: `Incident : ${s.summary}`, primary: "C_EST_NOTE" };
      return s.catalogItemId && s.catalogItemLabel
        ? { tone: "ambre", title: `Manque : ${s.catalogItemLabel}`, primary: "VOIR_ARTICLE" }
        : { tone: "ambre", title: `Manque : ${s.summary}`, primary: "C_EST_NOTE" };
    case "OPPORTUNITE":
      return { tone: "neutre", title: s.summary, primary: "PREPARER_DEVIS" };
  }
}

export type TranscriptLine =
  | { kind: "attente"; text: string }
  | { kind: "texte"; text: string; note?: string }
  | { kind: "vide"; text: string; note?: string }
  | { kind: "echec"; text: string; retry: boolean };

const PURGED_NOTE = "Vocal effacé (90 jours), texte gardé";

/** Texte affiché sous un vocal ; `null` = rien à afficher (photo, ou vocal reçu avant l'étape 2). */
export function transcriptLine(t: TranscriptDTO | null, purged: boolean): TranscriptLine | null {
  if (!t) return null;
  if (t.status === "EN_ATTENTE") return { kind: "attente", text: "Mise par écrit en cours…" };
  if (t.status === "ECHEC") return { kind: "echec", text: "Impossible de mettre ce vocal par écrit. Vous pouvez toujours l'écouter.", retry: t.canRetry && !purged };
  const text = (t.text ?? "").trim();
  const note = purged ? { note: PURGED_NOTE } : {};
  return text ? { kind: "texte", text, ...note } : { kind: "vide", text: "Aucune parole détectée. Vous pouvez l'écouter.", ...note };
}

/** Prénom de l'auteur pour l'en-tête et la carte ; libellé sobre si le nom est vide (ajustement 4 de Nicolas). */
export function spokenBy(name: string): { heading: string; source: string } {
  const first = name.trim().split(/\s+/)[0] ?? "";
  return first ? { heading: `Ce qu'a dit ${first} :`, source: `d'après le vocal de ${first}` } : { heading: "Ce qui a été dit :", source: "d'après le vocal" };
}

/** Vocal mis par écrit depuis plus de 90 jours : ses octets sont effacés (ADR-013), le texte est gardé. */
export function isVocalPurgeDue(transcribedAt: Date, now: Date): boolean {
  return now.getTime() - transcribedAt.getTime() > VOCAL_RETENTION_DAYS * 86_400_000;
}
