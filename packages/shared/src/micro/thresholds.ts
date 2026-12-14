import type { MicroSettings } from "./declaration.js";
import type { LedgerLine } from "./ledger.js";
import { findThreshold, NO_VAT_TERRITORIES, type TaxThreshold, type ThresholdActivity } from "./thresholds-data.js";

/*
 * Jauges des seuils de l'année (T2.4, ADR-030), règles confirmées par Nicolas le 14/12/2026 :
 * - CA encaissé de l'année civile (base du livre : HT si TVA facturée, montant encaissé en franchise) ;
 * - activité mixte : double condition, jamais additionnée — CA global ≤ seuil des ventes ET part services ≤ seuil des
 *   services (plafond micro et seuils de TVA) ;
 * - année de création : plafond micro au prorata des jours d'existence (arrondi à l'euro), aucun prorata pour la TVA ;
 * - seuil majoré de TVA franchi : TVA pour toute l'entreprise dès le jour du dépassement.
 */

export type GaugeFamily = "TVA" | "MICRO";
export type GaugeScope = "GLOBAL" | "SERVICES";
export type GaugeLevel = "OK" | "PROCHE" | "DEPASSE_BASE" | "DEPASSE_MAJORE";

export interface ThresholdGauge {
  family: GaugeFamily;
  scope: GaugeScope;
  cumulCents: number;
  baseLimitCents: number | null;
  /** Seuil majoré (TVA seulement). */
  majoreLimitCents: number | null;
  /** Cumul ÷ seuil de base, en points de base (10 000 = 100 %). */
  ratioBp: number | null;
  /** Date estimée où le seuil de base sera atteint cette année, au rythme des 90 derniers jours. */
  estimatedOn: string | null;
  level: GaugeLevel;
  unavailable: "NON_APPLICABLE" | "SEUIL_INCONNU" | null;
}

const DAY = 86_400_000;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);

export function thresholdGauges(lines: readonly LedgerLine[], thresholds: readonly TaxThreshold[], s: MicroSettings, chargesVat: boolean, today: string): ThresholdGauge[] {
  const year = today.slice(0, 4);
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const ofYear = lines.filter((l) => l.date >= yearStart && l.date <= today);
  const mixed = s.secondMicroActivity !== null;
  const servicesOnly = !mixed && s.microActivity !== "VENTE";
  // Part « services » d'une ligne : tout pour une activité de services seule, la part prestations pour une mixte.
  const servicesOf = (l: LedgerLine) => (servicesOnly ? l.baseCents : l.byNature.SERVICE);
  const scopes: { scope: GaugeScope; activity: ThresholdActivity; value: (l: LedgerLine) => number }[] = servicesOnly
    ? [{ scope: "SERVICES", activity: "SERVICES", value: servicesOf }]
    : mixed
      ? [
          { scope: "GLOBAL", activity: "VENTE", value: (l) => l.baseCents },
          { scope: "SERVICES", activity: "SERVICES", value: servicesOf },
        ]
      : [{ scope: "GLOBAL", activity: "VENTE", value: (l) => l.baseCents }];

  const historyFrom = [s.activityStart, ...lines.map((l) => l.date)].filter((d): d is string => !!d).sort()[0] ?? today;
  const enoughHistory = daysBetween(historyFrom, today) >= 30;
  const windowStart = addDays(today, -89);
  const creationYear = s.activityStart !== null && s.activityStart.slice(0, 4) === year;

  const gauge = (family: GaugeFamily, scope: (typeof scopes)[number]): ThresholdGauge => {
    const cumul = Math.max(0, ofYear.reduce((t, l) => t + scope.value(l), 0));
    const empty = { family, scope: scope.scope, cumulCents: cumul, baseLimitCents: null, majoreLimitCents: null, ratioBp: null, estimatedOn: null, level: "OK" as const };
    if (family === "TVA" && (chargesVat || NO_VAT_TERRITORIES.includes(s.territory))) return { ...empty, unavailable: "NON_APPLICABLE" };
    const q = { territory: s.territory, activity: scope.activity, date: today };
    const base = findThreshold(thresholds, { ...q, kind: family === "TVA" ? "TVA_FRANCHISE_BASE" : "MICRO_PLAFOND" });
    const majore = family === "TVA" ? findThreshold(thresholds, { ...q, kind: "TVA_FRANCHISE_MAJORE" }) : null;
    if (!base || (family === "TVA" && !majore)) return { ...empty, unavailable: "SEUIL_INCONNU" };
    let limit = base.amountCents;
    if (family === "MICRO" && creationYear) {
      const days = daysBetween(s.activityStart!, yearEnd) + 1;
      limit = Number((2n * BigInt(limit) * BigInt(days) + 365n * 100n) / (2n * 365n * 100n)) * 100;
    }
    const level: GaugeLevel =
      majore && cumul > majore.amountCents ? "DEPASSE_MAJORE" : cumul > limit ? "DEPASSE_BASE" : cumul * 10 >= limit * 8 ? "PROCHE" : "OK";
    let estimatedOn: string | null = null;
    if (enoughHistory && cumul < limit) {
      const recent = ofYear.filter((l) => l.date >= windowStart).reduce((t, l) => t + scope.value(l), 0);
      if (recent > 0) {
        const days = Math.ceil(((limit - cumul) * 90) / recent);
        estimatedOn = days <= daysBetween(today, yearEnd) ? addDays(today, days) : null;
      }
    }
    return {
      family,
      scope: scope.scope,
      cumulCents: cumul,
      baseLimitCents: limit,
      majoreLimitCents: majore?.amountCents ?? null,
      ratioBp: Math.floor((cumul * 10_000) / limit),
      estimatedOn,
      level,
      unavailable: null,
    };
  };
  return [...scopes.map((sc) => gauge("TVA", sc)), ...scopes.map((sc) => gauge("MICRO", sc))];
}
