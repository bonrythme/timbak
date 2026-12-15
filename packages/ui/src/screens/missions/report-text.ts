import type { CardPrimary, SuggestionDTO } from "@timbak/shared";

/** Bouton principal de la carte à valider (T3.2 étape 2), accordé au métier (« Marquer terminée » pour une intervention). */
export function cardButton(primary: CardPrimary, feminine: boolean): string {
  const e = feminine ? "e" : "";
  switch (primary) {
    case "MARQUER_TERMINEE":
      return `Marquer terminé${e}`;
    case "MARQUER_COMMENCEE":
      return `Marquer commencé${e}`;
    case "C_EST_NOTE":
      return "C'est noté";
    case "VOIR_ARTICLE":
      return "Voir l'article";
    case "PREPARER_DEVIS":
      return "Préparer un devis";
  }
}

/** Étiquette posée sur le vocal une fois la preuve notée par le dirigeant. */
export function suggestionTag(s: SuggestionDTO): string | null {
  return s.intent === "PREUVE" && s.state === "FAITE" ? "Preuve" : null;
}

/** Texte de départ de « Dicter un devis » ouvert depuis une carte « Préparer un devis ». */
export function prefilledQuoteText(summary: string, clientName: string | null): string {
  const client = clientName?.trim();
  return client ? `Pour ${client} : ${summary}` : summary;
}

/** Texte du bandeau [Annuler] : rien n'est encore fait pendant les 5 s (même mot que les autres bandeaux). */
export function undoLabel(to: "COMMENCEE" | "TERMINEE", feminine: boolean): string {
  const e = feminine ? "e" : "";
  return to === "TERMINEE" ? `« Terminé${e} » programmé` : `« Commencé${e} » programmé`;
}
