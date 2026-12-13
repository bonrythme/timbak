import type { PendingActionDto } from "@timbak/shared";

/** Phrase montrée pour une action qui n'a pas abouti. « Pas parti » seulement quand c'est certain. */
export function failedMessage(outcome: PendingActionDto["outcome"]): string {
  switch (outcome) {
    case "REFUSE":
      return "Pas parti : adresse ou contenu refusé par le service d'envoi.";
    case "INCERTAIN":
      return "Envoi non confirmé : vérifiez avant de renvoyer.";
    default:
      return "Pas parti : l'envoi n'a pas pu se faire.";
  }
}
