import { isoDateSchema, type ActivityType, type Period, type TaxKind, type TaxRate, type Territory } from "./schemas.js";

export interface RateQuery {
  tax: TaxKind;
  territory: Territory;
  activityType: ActivityType;
  period: Period;
  /** Date `AAAA-MM-JJ` à laquelle le taux doit s'appliquer. */
  date: string;
}

const sameKey = (r: TaxRate, q: Omit<RateQuery, "date">) =>
  r.tax === q.tax && r.territory === q.territory && r.activityType === q.activityType && r.period === q.period;

/**
 * Taux en vigueur à une date : la ligne la plus récente dont la date d'effet ne dépasse pas la date.
 * `null` s'il n'y en a pas, ou si cette ligne dit que le taux ne s'applique plus. Jamais de valeur par défaut.
 */
export function findRate(rates: readonly TaxRate[], q: RateQuery): TaxRate | null {
  const date = isoDateSchema.parse(q.date);
  let best: TaxRate | null = null;
  for (const r of rates) {
    // Les dates ISO se comparent comme des chaînes.
    if (sameKey(r, q) && r.effectiveFrom <= date && (best === null || r.effectiveFrom > best.effectiveFrom)) best = r;
  }
  return best?.rateBp == null ? null : best;
}

/** Tous les taux en vigueur à une date pour un territoire, triés par impôt, activité et période. */
export function applicableRates(rates: readonly TaxRate[], territory: Territory, date: string): TaxRate[] {
  const keys = new Map<string, Omit<RateQuery, "date">>();
  for (const r of rates) {
    if (r.territory !== territory) continue;
    keys.set([r.tax, r.activityType, r.period].join("|"), { tax: r.tax, territory, activityType: r.activityType, period: r.period });
  }
  return [...keys.keys()]
    .sort()
    .map((k) => findRate(rates, { ...keys.get(k)!, date }))
    .filter((r): r is TaxRate => r !== null);
}
