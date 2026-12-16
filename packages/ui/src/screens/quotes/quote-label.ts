import type { QuoteDisplayState, SignBlocker } from "@timbak/shared";
import type { Tone } from "../catalog/stock-label.js";

/** « 2026-12-02 » → « 02/12/2026 ». Affichage seulement. */
export function frDate(isoDay: string): string {
  const [y, m, d] = isoDay.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

/** Instant ISO → jour à Paris, « 13/12/2026 » (l'heure de l'appareil peut être ailleurs). */
export function frDateParis(iso: string): string {
  return new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(iso));
}

/** Heure « 10:42 » à Paris (comme les dates des devis). */
export function frTimeParis(iso: string): string {
  return new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

/** Jour « 16/12/2026 » au fuseau de l'entreprise (T4.2) ; fuseau inconnu → Paris. */
export function frDateIn(iso: string, timeZone: string): string {
  return safeFormat(iso, timeZone, { day: "2-digit", month: "2-digit", year: "numeric" });
}

/** Heure « 09:30 » au fuseau de l'entreprise (T4.2) ; fuseau inconnu → Paris. */
export function frTimeIn(iso: string, timeZone: string): string {
  return safeFormat(iso, timeZone, { hour: "2-digit", minute: "2-digit" });
}

function safeFormat(iso: string, timeZone: string, o: Intl.DateTimeFormatOptions): string {
  try {
    return new Intl.DateTimeFormat("fr-FR", { timeZone, ...o }).format(new Date(iso));
  } catch {
    return new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", ...o }).format(new Date(iso));
  }
}

/** État d'un devis en mots simples ; la couleur double le texte. Aucun rouge : rien ne bloque. */
export function quoteStateLabel(state: QuoteDisplayState, validUntil: string | null): { text: string; tone: Tone } {
  switch (state) {
    case "BROUILLON":
      return { text: "Brouillon", tone: "neutral" };
    case "EN_ATTENTE":
      return { text: "Signé, en attente du client", tone: "pending" };
    case "EXPIRE":
      return { text: validUntil ? `Expiré le ${frDate(validUntil)}` : "Expiré", tone: "neutral" };
    case "ACCEPTE":
      return { text: "Accepté", tone: "ok" };
    case "REFUSE":
      return { text: "Refusé", tone: "neutral" };
    case "REMPLACE":
      return { text: "Remplacé", tone: "neutral" };
    case "ANNULE":
      return { text: "Annulé", tone: "neutral" };
  }
}

/** Ce qui empêche de signer, et où aller pour le régler. */
export const BLOCKER_TEXT: Record<SignBlocker, { text: string; fix: "SIGNATURE" | "TAXES" | "EDIT" | null; action?: string }> = {
  SIGNATURE_MANQUANTE: { text: "Enregistrez d'abord votre signature.", fix: "SIGNATURE", action: "Enregistrer ma signature" },
  TAUX_A_CONFIRMER: { text: "Confirmez d'abord vos taux.", fix: "TAXES", action: "Confirmer mes taux" },
  TVA_INDISPONIBLE: { text: "Un taux de TVA de ce devis n'existe pas dans votre territoire. Changez-le.", fix: "EDIT", action: "Modifier le devis" },
  SANS_CLIENT: { text: "Choisissez le client.", fix: "EDIT", action: "Modifier le devis" },
  CLIENT_ANONYMISE: { text: "Ce client a été anonymisé : choisissez un autre client.", fix: "EDIT", action: "Modifier le devis" },
  SANS_LIGNE: { text: "Ajoutez au moins une ligne.", fix: "EDIT", action: "Modifier le devis" },
  IDENTITE_MANQUANTE: { text: "Complétez d'abord les informations de votre entreprise.", fix: null },
};

/** Acomptes proposés (points de base). */
export const DEPOSIT_CHOICES = [null, 2000, 3000, 4000, 5000] as const;
