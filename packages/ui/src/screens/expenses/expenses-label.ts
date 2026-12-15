import { formatBasisPoints, formatCents, formatIsoDate, type ExpenseRowDto } from "@timbak/shared";

/*
 * T2.6 étape 2 (ADR-037) — textes de l'écran « Mes frais ». Aucun calcul : montants et taux viennent du serveur.
 */
export const ALL_CLASSIFIED = "Tout est classé.";
export const EMPTY = "Aucun frais sur cette période.";
export const VAT_UNKNOWN = "TVA à préciser";
export const ADD = "+ Ajouter un frais";
export const SAME_PAYMENT = "C'est le même paiement";
export const UNLINK = "Délier";
export const NOT_EXPENSE_HELP = "Ce qui n'est pas un frais de l'entreprise (vos cotisations, votre rémunération, un virement entre vos comptes) n'est pas compté.";

export function toClassifyTab(t: { count: number; cents: number }): string {
  return t.count === 0 ? "À classer" : `À classer (${t.count} · ${formatCents(t.cents)})`;
}
export const classifiedTab = (n: number) => `Classés (${n})`;
export const safeButton = (n: number) => (n === 1 ? "Valider la proposition sûre" : `Valider les ${n} propositions sûres`);

export function sourceLabel(r: Pick<ExpenseRowDto, "source" | "supplier" | "label" | "number">): string {
  if (r.source === "BANQUE") return `Sortie bancaire · ${r.label}`;
  if (r.source === "RECUE") return `Facture reçue · ${r.supplier ?? "Fournisseur"}${r.number ? ` n° ${r.number}` : ""}`;
  return `Ajouté à la main · ${r.supplier ?? ""}${r.label && r.label !== r.supplier ? ` · ${r.label}` : ""}`;
}

export const suggestionNote = (by: "FOURNISSEUR" | "MOTS") => (by === "FOURNISSEUR" ? "proposé : même fournisseur" : "proposé : d'après le libellé");

export function proposalLabel(p: { on: string; label: string; amountCents: number }): string {
  return `Ressemble à la sortie du ${formatIsoDate(p.on)} « ${p.label} » ${formatCents(Math.abs(p.amountCents))}`;
}
/** Sortie proposée au lien, montrée seule : le document qu'elle semble payer. */
export function underDocLabel(d: Pick<ExpenseRowDto, "source" | "supplier" | "label" | "number" | "on">): string {
  return `Ressemble à : ${sourceLabel(d)} du ${formatIsoDate(d.on)}. Sinon, classez-la ci-dessous.`;
}
export const paidButton = (on: string) => `Signaler qu'elle est payée le ${formatIsoDate(on)}`;

export function vatLabel(v: ExpenseRowDto["vat"]): string {
  if (!v || v.mode === null) return "";
  switch (v.mode) {
    case "TAUX":
      return `TVA ${formatBasisPoints(v.rateBp ?? 0)}`;
    case "MONTANT":
      return `TVA du ticket : ${formatCents(v.cents ?? 0)}`;
    case "SANS_TVA":
      return "Pas de TVA";
    case "NON_RECUPERABLE":
      return "TVA non récupérable";
    case "INCONNUE":
      return VAT_UNKNOWN;
    case "FACTURE":
      return "TVA de la facture";
  }
}
