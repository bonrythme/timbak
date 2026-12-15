import { splitDeposit } from "../invoices/deposit.js";
import type { ExpenseSource, ExpenseVatMode } from "./categories.js";

/*
 * T2.6 étape 2 (ADR-037) — montant compté d'un frais, recalculé à la lecture. Franchise : TTC. Entreprise à TVA :
 * HT + TVA non récupérable ; « je ne sais pas » (ou fiche faite en franchise) : TTC, signalé « TVA à préciser ».
 * HT tiré du TTC par la formule des acomptes (ADR-029). Avoir fournisseur : négatif, quel que soit le signe lu.
 */
export interface VatChoice {
  mode: ExpenseVatMode | null;
  rateBp: number | null;
  cents: number | null;
}
export interface AmountInput {
  source: ExpenseSource;
  /** TTC lu (facture reçue, peut être vide) ou payé (sortie, saisie), positif. */
  ttcCents: number | null;
  /** HT de la facture reçue. */
  invoiceHtCents: number | null;
  isCreditNote: boolean;
  /** Montants saisis pour une facture reçue illisible. */
  override: { ttcCents: number; htCents: number | null } | null;
  vat: VatChoice;
}

export function htFromTtc(ttcCents: number, rateBp: number): number {
  if (ttcCents === 0) return 0;
  const sign = ttcCents < 0 ? -1 : 1;
  return sign * splitDeposit(Math.abs(ttcCents), [{ vatBp: rateBp, weightCents: 1 }], true).totalHtCents;
}

/** `null` : montant inconnu (facture illisible sans montants saisis). */
export function countedAmount(a: AmountInput, chargesVat: boolean): { cents: number; vatUnknown: boolean } | null {
  const ttc = a.override ? a.override.ttcCents : a.ttcCents;
  if (ttc === null) return null;
  const abs = Math.abs(ttc);
  const sign = a.isCreditNote ? -1 : 1;
  const out = (cents: number, vatUnknown = false) => ({ cents: sign * cents, vatUnknown });
  if (!chargesVat) return out(abs);
  switch (a.vat.mode) {
    case "FACTURE": {
      const ht = a.override ? a.override.htCents : a.invoiceHtCents;
      return ht === null ? out(abs, true) : out(Math.abs(ht));
    }
    case "TAUX":
      return out(a.vat.rateBp === null ? abs : htFromTtc(abs, a.vat.rateBp), a.vat.rateBp === null);
    case "MONTANT":
      return out(abs - Math.min(abs, Math.abs(a.vat.cents ?? 0)));
    case "SANS_TVA":
    case "NON_RECUPERABLE":
      return out(abs);
    default:
      return out(abs, true);
  }
}
