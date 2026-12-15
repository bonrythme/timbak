/*
 * T2.6 étape 2 (ADR-037) — catégories fixes des frais. Les deux premières sont les frais « directs »
 * (« Après achats et sous-traitance ») ; « pas un frais » n'est jamais compté.
 */
export const EXPENSE_CATEGORIES = [
  "MATERIAUX",
  "SOUS_TRAITANCE",
  "VEHICULE",
  "OUTILLAGE",
  "LOCAL",
  "ASSURANCES",
  "TELEPHONE",
  "LOGICIELS",
  "BANQUE",
  "PUBLICITE",
  "COMPTABLE",
  "SALAIRES",
  "FOURNITURES",
  "AUTRES",
  "PAS_UN_FRAIS",
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];
export type CountedCategory = Exclude<ExpenseCategory, "PAS_UN_FRAIS">;
export const COUNTED_CATEGORIES = EXPENSE_CATEGORIES.filter((c): c is CountedCategory => c !== "PAS_UN_FRAIS");
export const DIRECT_CATEGORIES: readonly CountedCategory[] = ["MATERIAUX", "SOUS_TRAITANCE"];

export const NOT_EXPENSE_REASONS = ["COTISATIONS_IMPOTS", "REMUNERATION_PERSO", "VIREMENT_INTERNE", "DEJA_COMPTE", "AUTRE"] as const;
export type NotExpenseReason = (typeof NOT_EXPENSE_REASONS)[number];

export const EXPENSE_VAT_MODES = ["FACTURE", "TAUX", "MONTANT", "SANS_TVA", "NON_RECUPERABLE", "INCONNUE"] as const;
export type ExpenseVatMode = (typeof EXPENSE_VAT_MODES)[number];

export const EXPENSE_SOURCES = ["RECUE", "BANQUE", "SAISIE"] as const;
export type ExpenseSource = (typeof EXPENSE_SOURCES)[number];

const LABELS: Record<ExpenseCategory, string> = {
  MATERIAUX: "Matériaux et marchandises",
  SOUS_TRAITANCE: "Sous-traitance",
  VEHICULE: "Véhicule et déplacements",
  OUTILLAGE: "Outillage et équipement",
  LOCAL: "Local (loyer, charges, énergie)",
  ASSURANCES: "Assurances",
  TELEPHONE: "Téléphone et internet",
  LOGICIELS: "Logiciels et abonnements",
  BANQUE: "Frais bancaires",
  PUBLICITE: "Publicité et communication",
  COMPTABLE: "Comptable et conseils",
  SALAIRES: "Salaires et charges du personnel",
  FOURNITURES: "Fournitures et petit matériel",
  AUTRES: "Autres frais",
  PAS_UN_FRAIS: "Pas un frais",
};
export const categoryLabel = (c: ExpenseCategory): string => LABELS[c];

const REASONS: Record<NotExpenseReason, string> = {
  COTISATIONS_IMPOTS: "Cotisations, impôts et TVA",
  REMUNERATION_PERSO: "Rémunération ou retrait du dirigeant, dépense personnelle",
  VIREMENT_INTERNE: "Virement entre mes comptes",
  DEJA_COMPTE: "Déjà compté (paie plusieurs factures reçues)",
  AUTRE: "Autre",
};
export const notExpenseReasonLabel = (r: NotExpenseReason): string => REASONS[r];
