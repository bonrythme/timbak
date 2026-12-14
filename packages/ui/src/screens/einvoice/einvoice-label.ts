import { formatCents, REFUSAL_REASONS, type EinvoiceConnectionState, type ReceivedInvoiceState, type RefusalReason, type StatusKind } from "@timbak/shared";

/**
 * Libellés des « Factures reçues » (T2.4 étape 3a, ADR-032). Affichage seulement : montants et états viennent du
 * serveur. Jamais de mot technique : « plateforme officielle », « contrôle d'identité ».
 */

export type Tone = "ok" | "pending" | "muted";
type RequestState = "EN_ATTENTE" | "ANNULEE" | "ENVOYEE" | "REFUSEE_PAR_PLATEFORME" | "INCERTAINE";

const CONNECTION: Record<EinvoiceConnectionState, { text: string; tone: Tone }> = {
  AUCUN: { text: "Pas encore activé", tone: "muted" },
  EN_VERIFICATION: { text: "Vérification de votre identité en cours", tone: "pending" },
  NON_INSCRIT: { text: "Branché, mais vos factures arrivent encore sur votre autre plateforme", tone: "pending" },
  ACTIF: { text: "Actif : vos factures fournisseurs arrivent ici", tone: "ok" },
  A_RECONNECTER: { text: "Accès expiré ou retiré : reconnectez-vous", tone: "pending" },
  DEBRANCHE: { text: "Débranché : Timbak ne lit plus vos factures fournisseurs", tone: "muted" },
};
export const connectionText = (s: EinvoiceConnectionState) => CONNECTION[s];

export const SIRET_CHANGE_TEXT = "Le SIRET de votre entreprise a changé depuis l'activation. Contactez-nous pour brancher le nouveau.";

export function activationBlockedText(reason: string | null): string | null {
  if (reason === null) return null;
  if (reason === "SIRET_A_COMPLETER") return "Vérifiez d'abord le SIRET de votre entreprise.";
  if (reason === "SIRET_CHANGE") return SIRET_CHANGE_TEXT;
  return "L'activation n'est pas disponible pour l'instant.";
}

const STATE: Record<ReceivedInvoiceState, { text: string; tone: Tone }> = {
  A_REGARDER: { text: "À regarder", tone: "pending" },
  VALIDEE: { text: "Validée", tone: "ok" },
  PAYEE: { text: "Payée", tone: "ok" },
  REFUSEE: { text: "Refusée", tone: "muted" },
  ANCIENNE: { text: "Reçue avant l'activation", tone: "muted" },
};
export const stateText = (s: ReceivedInvoiceState) => STATE[s];

export const reasonOptions = (): { value: RefusalReason; label: string }[] =>
  (Object.keys(REFUSAL_REASONS) as RefusalReason[]).map((value) => ({ value, label: REFUSAL_REASONS[value].label }));

export const documentWord = (isCreditNote: boolean) => (isCreditNote ? "Avoir" : "Facture");

/** Montant TTC tel que lu par le code (négatif pour un avoir), ou « Montants à vérifier ». */
export function amountText(i: { totalTtcCents: number | null; amountsToCheck: boolean }): string {
  if (i.totalTtcCents === null) return "Montants à vérifier";
  return i.amountsToCheck ? `${formatCents(i.totalTtcCents)} (montants à vérifier)` : formatCents(i.totalTtcCents);
}

/** Le seul bouton principal : « C'est bon » à regarder, « Je l'ai payée » validée ; rien pendant un envoi. */
export function primaryAction(state: ReceivedInvoiceState, request: RequestState | null): StatusKind | null {
  if (request === "EN_ATTENTE" || request === "INCERTAINE") return null;
  if (state === "A_REGARDER" || state === "ANCIENNE") return "VALIDEE";
  if (state === "VALIDEE") return "PAYEE";
  return null;
}

const GESTURE: Record<StatusKind, string> = { VALIDEE: "« C'est bon »", PAYEE: "« Je l'ai payée »", REFUSEE: "le refus" };

/** Où en est le dernier envoi (rien à dire quand il est parti ou a été annulé). */
export function requestText(r: { kind: StatusKind; state: RequestState } | null): string | null {
  if (!r) return null;
  switch (r.state) {
    case "EN_ATTENTE":
      return "Envoi en cours…";
    case "INCERTAINE":
      return `Envoi à vérifier : Timbak ne sait pas encore si ${GESTURE[r.kind]} est bien parti. Actualisez dans quelques minutes.`;
    case "REFUSEE_PAR_PLATEFORME":
      return `Pas envoyé : la plateforme officielle n'a pas accepté ${GESTURE[r.kind]}. Réessayez.`;
    default:
      return null;
  }
}
