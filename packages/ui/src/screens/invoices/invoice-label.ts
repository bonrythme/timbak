import type { InvoiceKind, InvoiceListItemDto, IssueBlocker, IssueReminder, PaymentMethod, QuoteDetailDto } from "@timbak/shared";
import type { Tone } from "../catalog/stock-label.js";

/** « 2026-12-02 » → « 02/12 » (liste et état d'une facture). */
export function frDayMonth(isoDay: string): string {
  return `${isoDay.slice(8, 10)}/${isoDay.slice(5, 7)}`;
}

/** Un avoir se lit en négatif dans les listes (il réduit ce que le client doit). */
export function shownTotal(i: { kind: InvoiceKind; totalTtcCents: number }): number {
  return i.kind === "AVOIR" ? -i.totalTtcCents : i.totalTtcCents;
}

/** « Acompte » ou « Solde » devant le numéro, dans la liste des factures (T2.3 étape 2). */
export function kindPrefix(i: { kind: InvoiceKind; isBalance: boolean }): "Acompte" | "Solde" | null {
  if (i.kind === "ACOMPTE") return "Acompte";
  return i.kind === "FACTURE" && i.isBalance ? "Solde" : null;
}

/** Nom de la pièce, comme sur son PDF. */
export function documentTitle(i: { kind: InvoiceKind; deductions: readonly unknown[] }): string {
  if (i.kind === "AVOIR") return "Avoir";
  if (i.kind === "ACOMPTE") return "Facture d'acompte";
  return i.deductions.length > 0 ? "Facture de solde" : "Facture";
}

/** État d'un acompte dans la fiche du devis. */
export function depositStateLabel(state: QuoteDetailDto["deposits"][number]["state"]): { text: string; tone: Tone } {
  switch (state) {
    case "BROUILLON":
      return { text: "Brouillon", tone: "neutral" };
    case "PAYEE":
      return { text: "Payé", tone: "ok" };
    case "EN_RETARD":
      return { text: "En retard", tone: "pending" };
    case "ANNULEE_PAR_AVOIR":
      return { text: "Annulé par un avoir", tone: "neutral" };
    case "A_REMBOURSER":
      return { text: "Trop payé : à rembourser", tone: "pending" };
    case "A_PAYER":
    default:
      return { text: "À payer", tone: "pending" };
  }
}

/**
 * État d'une facture en mots simples ; la couleur double le texte. « En retard » reste en ambre : ce n'est pas un
 * blocage (CLAUDE.md §7, aucun rouge, aucune pastille à chiffre).
 */
export function invoiceLabel(i: Pick<InvoiceListItemDto, "kind" | "status" | "state" | "dueOn" | "paidOn" | "creditedInvoiceNumber" | "cancelledBy">): { text: string; tone: Tone } {
  if (i.status === "BROUILLON") return { text: "Brouillon", tone: "neutral" };
  if (i.kind === "AVOIR") return { text: i.creditedInvoiceNumber ? `Avoir sur ${i.creditedInvoiceNumber}` : "Avoir", tone: "neutral" };
  switch (i.state) {
    case "EN_RETARD":
      return { text: i.dueOn ? `En retard depuis le ${frDayMonth(i.dueOn)}` : "En retard", tone: "pending" };
    case "PAYEE":
      return { text: i.paidOn ? `Payée le ${frDayMonth(i.paidOn)}` : "Payée", tone: "ok" };
    case "ANNULEE_PAR_AVOIR":
      return { text: i.cancelledBy ? `Annulée par l'avoir ${i.cancelledBy}` : "Annulée par un avoir", tone: "neutral" };
    case "A_REMBOURSER":
      return { text: "Trop payé : à rembourser au client", tone: "pending" };
    case "A_PAYER":
    default:
      return { text: i.dueOn ? `À payer avant le ${frDayMonth(i.dueOn)}` : "À payer", tone: "pending" };
  }
}

/** Ce qui empêche d'émettre, et où aller pour le régler. */
export type BlockerFix = "CLIENT" | "SETTINGS" | "TAXES" | "EDIT" | "IDENTITY";
export const ISSUE_BLOCKER_TEXT: Record<IssueBlocker, { text: string; fix: BlockerFix | null; action?: string }> = {
  CLIENT_ANONYMISE: { text: "Ce client a été anonymisé : choisissez un autre client.", fix: "EDIT", action: "Modifier la facture" },
  CLIENT_INCOMPLET: { text: "La fiche du client est incomplète : adresse, et particulier ou professionnel.", fix: "CLIENT", action: "Compléter la fiche du client" },
  TVA_NUMERO_MANQUANT: { text: "Votre numéro de TVA doit figurer sur la facture.", fix: "SETTINGS", action: "Ajouter mon numéro de TVA" },
  CAPITAL_MANQUANT: { text: "Le capital de votre société doit figurer sur la facture.", fix: "SETTINGS", action: "Ajouter mon capital" },
  TAUX_NON_CONFIRMES: { text: "Confirmez d'abord vos taux de TVA.", fix: "TAXES", action: "Confirmer mes taux" },
  AUCUNE_LIGNE: { text: "Ajoutez au moins une ligne.", fix: "EDIT", action: "Modifier la facture" },
  DATE_TRAVAUX_INVALIDE: { text: "La date des travaux ou de la vente ne peut être ni dans le futur, ni il y a plus d'un an.", fix: "EDIT", action: "Modifier la facture" },
  IDENTITE_MANQUANTE: { text: "Complétez d'abord les informations de votre entreprise (nom, adresse, numéro SIRET).", fix: "IDENTITY", action: "Compléter mon entreprise" },
  ACOMPTE_NON_PREVU: { text: "Le devis ne prévoit pas d'acompte : choisissez un pourcentage ou un montant.", fix: "EDIT", action: "Modifier l'acompte" },
  ACOMPTE_TROP_GRAND: { text: "Cet acompte dépasse ce qui reste à demander sur le devis.", fix: "EDIT", action: "Modifier l'acompte" },
  ACOMPTES_SUPERIEURS: { text: "Les acomptes déjà facturés dépassent le montant des travaux : faites d'abord un avoir sur un acompte, ou revoyez les lignes.", fix: "EDIT", action: "Modifier la facture" },
};

/** Rappels en ambre, non bloquants. */
export const REMINDER_TEXT: Record<IssueReminder, string> = {
  TAUX_CHANGE_DEPUIS_DEVIS: "Un taux de TVA a changé depuis le devis : vérifiez les montants.",
  SIREN_MANQUANT: "Client professionnel sans SIREN : il sera obligatoire sur les factures à partir du 01/09/2027.",
  LIGNE_A_ZERO: "Une ligne est à 0 €.",
};

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  VIREMENT: "Virement",
  CHEQUE: "Chèque",
  ESPECES: "Espèces",
  CARTE: "Carte",
  AUTRE: "Autre",
};

/** Délais de paiement proposés (jours ; 0 = à réception). */
export const PAYMENT_DAY_CHOICES = [0, 15, 30, 45, 60] as const;
export const paymentDaysLabel = (d: number) => (d === 0 ? "À réception" : `${d} jours`);
