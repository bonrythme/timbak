/** Bornes d'un devis (conception T2.2 §6). */
export const QUOTE_LIMITS = Object.freeze({
  maxLines: 200,
  /** Quantité d'une ligne, en millièmes : 0,001 à 1 000 000. */
  minQtyMilli: 1,
  maxQtyMilli: 1_000_000_000,
  /** Prix unitaire HT : 1 000 000,00 € au plus. */
  maxUnitPriceCents: 100_000_000,
  /** Total TTC : 100 000 000,00 € au plus. */
  maxTotalCents: 10_000_000_000,
  minValidityDays: 1,
  maxValidityDays: 365,
  maxDepositBp: 10_000,
});
