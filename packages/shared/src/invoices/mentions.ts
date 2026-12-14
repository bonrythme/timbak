import type { Territory } from "../tax-rates/schemas.js";
import type { ClientKind } from "./constants.js";

/** Date à partir de laquelle la franchise de TVA cite le CIBS (ordonnance n° 2026-671 ; Légifrance LEGIARTI000054524584 ; BOFiP BOI-RES-TVA-000253, ACTU-2026-00126 ; 293 B toléré jusqu'au 30/06/2028). */
export const FRANCHISE_CIBS_FROM = "2027-01-01";

/**
 * Mention de franchise de TVA selon la date et le territoire du document (facture ou devis).
 * L'article L. 233-3 du CIBS (Légifrance, en vigueur le 01/01/2027) vise l'entreprise rattachée à la métropole :
 * hors métropole, on garde la référence 293 B, tolérée jusqu'au 30/06/2028, en attendant de vérifier l'article dédié.
 */
export function franchiseMention(documentDate: string, territory: Territory): string {
  return territory === "FR_METRO" && documentDate >= FRANCHISE_CIBS_FROM
    ? "TVA non applicable, article L. 233-3 du CIBS"
    : "TVA non applicable, article 293 B du CGI";
}

export interface MentionContext {
  issuedOn: string;
  territory: Territory;
  chargesVat: boolean;
  company: { isIndividual: boolean; isCommercialCompany: boolean; shareCapitalCents: number | null; registration: string | null };
  clientKind: ClientKind;
  hasGoods: boolean;
  settings: { latePenaltyText: string; discountText: string; vatOnDebits: boolean; approvedCenter: boolean };
  insurance: { insurerName: string | null; insurancePolicy: string | null; insuranceArea: string | null };
}

/** Mentions imprimées, choisies par le code et figées à l'émission (`mentions_snapshot`). */
export interface Mentions {
  individualTag: "EI" | null;
  capital: string | null;
  registration: string | null;
  franchise: string | null;
  latePenalty: string;
  lateIndemnity: string | null;
  discount: string;
  conformityGuarantee: string | null;
  vatOnDebits: string | null;
  approvedCenter: string | null;
  insurance: string | null;
}

const euros = (cents: number) => `${new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100).replace(/[  ]/g, " ")} €`;

export function invoiceMentions(c: MentionContext): Mentions {
  const ins = c.insurance;
  const insurance = ins.insurerName
    ? [`Assurance professionnelle : ${ins.insurerName}`, ins.insurancePolicy ? `contrat n° ${ins.insurancePolicy}` : null, ins.insuranceArea ? `couverture : ${ins.insuranceArea}` : null]
        .filter(Boolean)
        .join(", ")
    : null;
  return {
    individualTag: c.company.isIndividual ? "EI" : null,
    capital: c.company.isCommercialCompany && c.company.shareCapitalCents ? `Capital : ${euros(c.company.shareCapitalCents)}` : null,
    registration: c.company.registration,
    franchise: c.chargesVat ? null : franchiseMention(c.issuedOn, c.territory),
    latePenalty: c.settings.latePenaltyText,
    lateIndemnity: c.clientKind === "PROFESSIONNEL" ? "Indemnité forfaitaire pour frais de recouvrement en cas de retard de paiement : 40 €" : null,
    discount: `Escompte pour paiement anticipé : ${c.settings.discountText}`,
    conformityGuarantee: c.clientKind === "PARTICULIER" && c.hasGoods ? "Garantie légale de conformité : 2 ans à compter de la livraison" : null,
    vatOnDebits: c.settings.vatOnDebits ? "Option pour le paiement de la taxe d'après les débits" : null,
    approvedCenter: c.settings.approvedCenter
      ? "Membre d'un centre de gestion agréé : le règlement par chèque et par carte bancaire est accepté."
      : null,
    insurance,
  };
}
