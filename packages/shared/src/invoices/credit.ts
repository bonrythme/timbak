import { documentTotals, type DocumentTotals, type PricedLine, type RateTotal } from "../documents/totals.js";

/** Quantité encore créditable sur une ligne de facture (millièmes). */
export function creditableQty(invoicedMilli: number, alreadyCreditedMilli: number): number {
  const rest = invoicedMilli - alreadyCreditedMilli;
  if (!Number.isSafeInteger(rest) || rest < 0) throw new RangeError("déjà crédité au-delà de la quantité facturée");
  return rest;
}

export interface CreditedSoFar {
  totalHtCents: number;
  byRate: readonly RateTotal[];
}

/**
 * Totaux d'un avoir (conception T2.3 §7). Chaque avoir arrondit sa TVA une fois par taux (ADR-006), puis :
 * - base et TVA de chaque taux sont plafonnées au reste non crédité de la facture (jamais plus que facturé) ;
 * - l'avoir qui crédite tout ce qui reste prend exactement le reste, pour que la somme des avoirs tombe au centime.
 * Sans TVA, le plafond porte sur le total HT.
 */
export function creditNoteTotals(input: {
  lines: readonly PricedLine[];
  invoice: CreditedSoFar;
  credited: CreditedSoFar;
  creditsEverything: boolean;
  chargesVat: boolean;
}): DocumentTotals {
  const computed = documentTotals(input.lines, { chargesVat: input.chargesVat });
  const credited = new Map(input.credited.byRate.map((r) => [r.vatBp, r]));
  const restOf = (r: RateTotal): RateTotal => {
    const c = credited.get(r.vatBp);
    return { vatBp: r.vatBp, baseCents: r.baseCents - (c?.baseCents ?? 0), vatCents: r.vatCents - (c?.vatCents ?? 0) };
  };
  let byRate: RateTotal[];
  let ht: number;
  if (!input.chargesVat) {
    byRate = [];
    const restHt = input.invoice.totalHtCents - input.credited.totalHtCents;
    ht = input.creditsEverything ? restHt : Math.min(computed.totalHtCents, restHt);
  } else if (input.creditsEverything) {
    byRate = input.invoice.byRate.map(restOf).filter((r) => r.baseCents > 0 || r.vatCents > 0);
    ht = byRate.reduce((s, r) => s + r.baseCents, 0);
  } else {
    const rest = new Map(input.invoice.byRate.map((r) => [r.vatBp, restOf(r)]));
    byRate = computed.byRate.map((r) => {
      const max = rest.get(r.vatBp) ?? { vatBp: r.vatBp, baseCents: 0, vatCents: 0 };
      return { vatBp: r.vatBp, baseCents: Math.min(r.baseCents, max.baseCents), vatCents: Math.min(r.vatCents, max.vatCents) };
    });
    ht = byRate.reduce((s, r) => s + r.baseCents, 0);
  }
  if (ht < 0 || byRate.some((r) => r.baseCents < 0 || r.vatCents < 0)) throw new RangeError("avoir au-delà de la facture");
  const vat = byRate.reduce((s, r) => s + r.vatCents, 0);
  return { lines: computed.lines, byRate, totalHtCents: ht, totalVatCents: vat, totalTtcCents: ht + vat };
}
