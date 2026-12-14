import type { EinvoiceInfoDto } from "@timbak/shared";

/**
 * Libellés de l'envoi de nos factures par la plateforme officielle (T2.4 étape 3b, ADR-033). Affichage seulement :
 * l'étiquette vient du serveur. Jamais de mot technique : on dit « la plateforme officielle ».
 */

export type OutgoingTone = "ok" | "pending" | "blocked" | "muted";
export const OUTGOING_TONE_CLASS: Record<OutgoingTone, string> = {
  ok: "text-status-success",
  pending: "text-status-pending",
  blocked: "text-status-warning",
  muted: "text-text-muted",
};

/** Mots interdits à l'écran (CLAUDE.md § 7), vérifiés par les tests. */
export const FORBIDDEN_WORDS = ["Factur-X", "PDP", "PPF", "Peppol", "XML", "OAuth", "KYC", "OCR", "API", "e-reporting", "B2C", "flux"];

const STATUS: Record<EinvoiceInfoDto["label"], { text: string; tone: OutgoingTone }> = {
  EN_COURS: { text: "Envoi en cours", tone: "pending" },
  A_VERIFIER: { text: "Envoi à vérifier", tone: "pending" },
  DEPOSEE: { text: "Déposée", tone: "ok" },
  RECUE: { text: "Reçue par le client", tone: "ok" },
  APPROUVEE: { text: "Approuvée par le client", tone: "ok" },
  REJETEE: { text: "Rejetée par la plateforme", tone: "blocked" },
  REFUSEE: { text: "Refusée par le client", tone: "blocked" },
  PAS_ENVOYEE: { text: "Pas envoyée", tone: "pending" },
};
export const outgoingStatusText = (i: EinvoiceInfoDto) => STATUS[i.label];

/** Rejet ou refus : à corriger par un avoir et une copie (parcours existant). */
export const needsCorrection = (i: EinvoiceInfoDto | null) => i !== null && (i.label === "REJETEE" || i.label === "REFUSEE");

/**
 * Gestes de la fiche d'une facture (suivi 3b demandé par Nicolas) : partie par la plateforme, l'email n'est plus qu'une
 * copie (bouton secondaire) ; refusée ou rejetée, « Corrigez-la » est l'action principale. Un avoir (e = null) ou une
 * facture pas envoyée par la plateforme garde « Envoyer au client » en principal.
 */
export function emailActions(e: EinvoiceInfoDto | null): { emailButton: string; emailPrimary: boolean; correctPrimary: boolean; noEmailText: string } {
  const viaPlatform = e !== null && e.label !== "PAS_ENVOYEE" && e.label !== "REJETEE";
  const correctPrimary = needsCorrection(e);
  return {
    emailButton: viaPlatform ? "Envoyer une copie par email" : "Envoyer au client",
    emailPrimary: !viaPlatform && !correctPrimary,
    correctPrimary,
    noEmailText: viaPlatform ? "Aucune copie envoyée par email." : "Pas encore envoyée au client.",
  };
}

export const A_VERIFIER_HINT = "Timbak ne sait pas encore si la facture est bien arrivée. Actualisez dans quelques minutes.";

export interface EinvoiceCheck {
  route: "PLATEFORME" | "EMAIL" | "A_VERIFIER";
  problems: string[];
  outsideDirectory: boolean;
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1).replace(/\.$/, "");

/** Ligne de l'aperçu avant « Émettre » ; null quand la facture ne concerne pas la plateforme. */
export function routeLines(c: EinvoiceCheck, clientName: string): { lines: string[]; tone: OutgoingTone; blocking: boolean } | null {
  if (c.problems.length > 0)
    return { lines: [...c.problems.map((p) => `La plateforme refuserait cette facture : ${lower(p)}.`), "Corrigez la facture avant de l'émettre."], tone: "blocked", blocking: true };
  if (c.route === "PLATEFORME") return { lines: [`Elle partira par la plateforme officielle à ${clientName}.`], tone: "ok", blocking: false };
  if (c.route === "A_VERIFIER") return { lines: ["Vérification impossible pour l'instant. Vous pouvez quand même émettre."], tone: "pending", blocking: false };
  if (c.outsideDirectory) return { lines: ["Ce client ne reçoit pas encore par la plateforme : envoyez-la par email."], tone: "muted", blocking: false };
  return null;
}

/** Texte du bandeau unique de 5 s avant l'émission (ADR-028) ; [Annuler] n'enregistre toujours rien. */
export function issueBannerText(route: EinvoiceCheck["route"] | null): string {
  return route === "PLATEFORME" || route === "A_VERIFIER" ? "Émission et envoi par la plateforme dans 5 s" : "Émission programmée";
}

/** Carte d'accueil : factures rejetées ou refusées, pas encore corrigées. */
export function refusedCardTitle(labels: readonly EinvoiceInfoDto["label"][]): string {
  const n = labels.length;
  const byClient = labels.every((l) => l === "REFUSEE");
  if (n === 1) return byClient ? "1 facture refusée par un client" : "1 facture rejetée par la plateforme";
  return byClient ? `${n} factures refusées par des clients` : `${n} factures refusées ou rejetées`;
}
