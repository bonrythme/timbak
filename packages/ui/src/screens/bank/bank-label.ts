import { addDays, formatCents, formatIsoDate, type AvailableResponseDto, type ToMatchListDto } from "@timbak/shared";
import { periodLabel } from "../micro/micro-label.js";

/** Libellés des écrans « Ma banque » (T2.4 étape 2). Affichage seulement : les montants viennent du serveur. */

export type Proposal = NonNullable<ToMatchListDto["lines"][number]["proposal"]>;
type DuePeriod = NonNullable<AvailableResponseDto["urssaf"]>["periods"][number];

/** Ce que Timbak a reconnu, en une ligne. */
export function proposalText(p: Proposal): string {
  switch (p.kind) {
    case "PAIEMENT_CREE":
      return `Facture ${p.invoiceNumber} · ${p.clientName} · reste ${formatCents(p.restCents)}`;
    case "PAIEMENT_RELIE":
      return `Déjà noté à la main le ${formatIsoDate(p.paidOn)} (${p.invoiceNumber})`;
    case "RECETTE_SANS_FACTURE":
      return "Aucune facture ne correspond";
    case "URSSAF":
      return p.start && p.end ? `Cotisations de ${periodLabel({ start: p.start, end: p.end })}` : "Cotisations URSSAF : choisissez la période";
    case "TVA":
      return `TVA payée jusqu'au ${formatIsoDate(p.paidUntil)}`;
  }
}

/** Le seul bouton principal de la ligne. */
export function proposalAction(p: Proposal): string {
  switch (p.kind) {
    case "PAIEMENT_CREE":
      return "Noter le paiement";
    case "PAIEMENT_RELIE":
      return "Relier";
    case "RECETTE_SANS_FACTURE":
      return "Ajouter comme recette sans facture";
    case "URSSAF":
    case "TVA":
      return "C'est payé";
  }
}

/** Montant à retirer : « − 845,00 € ». */
const minus = (cents: number) => `− ${formatCents(cents)}`;

export interface AvailableRow {
  key: "banque" | "urssaf" | "tva" | "disponible";
  label: string;
  amount: string;
}

/** Lignes de « Mon disponible » : en banque, cotisations (environ si une période est estimée), TVA (au plus), disponible. */
export function availableRows(a: AvailableResponseDto): AvailableRow[] {
  const av = a.available;
  if (!av) return [];
  const rows: AvailableRow[] = [{ key: "banque", label: `En banque (relevé du ${formatIsoDate(av.asOf)})`, amount: formatCents(av.bankCents) }];
  if (a.urssaf) rows.push({ key: "urssaf", label: a.urssaf.estimatedCents > 0 ? "Cotisations URSSAF à payer (environ)" : "Cotisations URSSAF à payer", amount: minus(a.urssaf.cents) });
  if (a.vat) rows.push({ key: "tva", label: "TVA à reverser (au plus)", amount: minus(a.vat.cents) });
  rows.push({ key: "disponible", label: "Disponible", amount: formatCents(av.availableCents) });
  return rows;
}

/** « février 2026 déclaré, non payé : 612,00 € · mars 2026 : environ 233,00 € ». */
export function urssafDetail(periods: readonly DuePeriod[]): string {
  return periods
    .filter((p) => !p.paid)
    .map((p) => (p.declaredCents !== null ? `${periodLabel(p)} déclaré, non payé : ${formatCents(p.declaredCents)}` : `${periodLabel(p)} : environ ${formatCents(p.estimatedCents)}`))
    .join(" · ");
}

export function vatDetail(paidUntil: string | null): string {
  const since = paidUntil ? `depuis le ${formatIsoDate(addDays(paidUntil, 1))}` : "depuis votre première facture";
  return `TVA de vos ventes ${since} ; celle de vos achats n'est pas encore connue.`;
}

export function importButtonLabel(count: number): string {
  if (count === 0) return "Enregistrer le solde";
  return count === 1 ? "Importer 1 opération" : `Importer ${count} opérations`;
}

/** « 12 déjà importées · 3 sur des jours déjà importés depuis un autre fichier ». */
export function skippedSummary(skipped: readonly { reason: "DEJA_IMPORTEE" | "JOUR_COUVERT" }[]): string {
  const known = skipped.filter((s) => s.reason === "DEJA_IMPORTEE").length;
  const covered = skipped.length - known;
  const parts: string[] = [];
  if (known) parts.push(`${known} déjà importée${known > 1 ? "s" : ""}`);
  if (covered) parts.push(`${covered} sur des jours déjà importés depuis un autre fichier`);
  return parts.join(" · ");
}

/** Ligne de relevé : « + 450,00 € » ou « − 612,00 € ». */
export const signedAmount = (cents: number) => (cents > 0 ? `+ ${formatCents(cents)}` : minus(-cents));

export type MatchedKind = ToMatchListDto["matched"][number]["kind"];

/** Pointage déjà fait, en une ligne (liste « Pointés récemment »). */
export function matchedText(kind: MatchedKind, invoiceNumber: string | null): string {
  switch (kind) {
    case "PAIEMENT_CREE":
      return `Paiement noté sur ${invoiceNumber ?? "la facture"}`;
    case "PAIEMENT_RELIE":
      return `Relié au paiement de ${invoiceNumber ?? "la facture"}`;
    case "RECETTE_SANS_FACTURE":
      return "Recette sans facture";
    case "URSSAF":
      return "Cotisations URSSAF payées";
    case "TVA":
      return "TVA payée";
    case "IGNOREE":
      return "Ignorée";
  }
}

export type Mark = AvailableResponseDto["marks"][number];

/** « Déjà payé » ou « TVA payée jusqu'au » noté sans opération, en une ligne (avec « Annuler »). */
export function markText(m: Mark): string {
  if (m.kind === "TVA") return `TVA notée payée jusqu'au ${m.paidUntil ? formatIsoDate(m.paidUntil) : "?"}`;
  return m.start && m.end ? `Cotisations de ${periodLabel({ start: m.start, end: m.end })} notées payées` : "Cotisations notées payées";
}
