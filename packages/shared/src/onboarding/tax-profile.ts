import { z } from "zod";
import { findRate } from "../tax-rates/find-rate.js";
import {
  ACTIVITY_TYPES,
  DOM_REDUCED_TERRITORIES,
  PERIODS,
  TAX_KINDS,
  basisPointsSchema,
  isoDateSchema,
  territorySchema,
  type ActivityType,
  type Period,
  type TaxKind,
  type TaxRate,
} from "../tax-rates/schemas.js";
import { urssafPeriod } from "../tax-rates/urssaf-period.js";

export const MICRO_ACTIVITIES = ["VENTE", "SERVICES_BIC", "LIBERAL_BNC", "LIBERAL_CIPAV"] as const;
export const CFP_CATEGORIES = ["ARTISAN", "COMMERCANT", "LIBERAL"] as const;
export const CHARGES_VAT = ["YES", "NO", "UNKNOWN"] as const;

/**
 * Date passée réelle à partir de 1900 : une entreprise peut avoir été créée bien avant 2000.
 * (isoDateSchema, réservé aux dates d'effet des taux, commence en 2000.)
 */
export const pastDateSchema = z
  .string()
  .regex(/^(19|20)\d{2}-\d{2}-\d{2}$/, "date attendue au format AAAA-MM-JJ, à partir de 1900")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "date inexistante");

/** Avant cette date, la table des taux n'a rien : une activité plus ancienne relève de la période la plus ancienne. */
const OLDEST_KNOWN_START = "2000-01-01";

export const DECLARATION_RHYTHMS = ["MENSUELLE", "TRIMESTRIELLE"] as const;

const taxAnswersObject = z
  .object({
    territory: territorySchema,
    isMicro: z.boolean(),
    microActivity: z.enum(MICRO_ACTIVITIES).nullable(),
    cfpCategory: z.enum(CFP_CATEGORIES).nullable(),
    vlOption: z.boolean().nullable(),
    activityStart: pastDateSchema.nullable(),
    chargesVat: z.enum(CHARGES_VAT),
    /** T2.4 : rythme de déclaration URSSAF (micro seulement). */
    declarationPeriod: z.enum(DECLARATION_RHYTHMS).nullable(),
    /** T2.4 : activité mixte = vente + une activité de services ou libérale. Vide = une seule activité. */
    secondMicroActivity: z.enum(MICRO_ACTIVITIES).nullable(),
  })
  .strict();
type RawAnswers = z.infer<typeof taxAnswersObject>;

const microCoherent = (a: RawAnswers) =>
  a.isMicro ? a.microActivity !== null && a.cfpCategory !== null && a.vlOption !== null : a.microActivity === null && a.cfpCategory === null && a.vlOption === null;
/** Vente + une autre activité, dans un sens ou dans l'autre ; rien pour une société. */
const secondCoherent = (a: RawAnswers) =>
  a.secondMicroActivity === null || (a.isMicro && a.microActivity !== null && (a.microActivity === "VENTE") !== (a.secondMicroActivity === "VENTE"));
const rhythmCoherent = (a: RawAnswers) => (a.isMicro ? a.declarationPeriod !== null : a.declarationPeriod === null);

/** Réponses du dirigeant à l'écran « Vos taux ». Rien n'y est déduit de l'annuaire sans sa confirmation. */
export const taxAnswersSchema = taxAnswersObject
  .refine(microCoherent, "réponses micro-entrepreneur incohérentes")
  .refine(secondCoherent, "deuxième activité incohérente")
  .refine(rhythmCoherent, "rythme de déclaration incohérent");

/** Réponses déjà enregistrées : une confirmation d'avant T2.4 n'a pas de rythme (carte « Complétez vos taux »). */
export const storedTaxAnswersSchema = taxAnswersObject
  .refine(microCoherent, "réponses micro-entrepreneur incohérentes")
  .refine(secondCoherent, "deuxième activité incohérente")
  .refine((a) => a.isMicro || a.declarationPeriod === null, "rythme de déclaration incohérent");
export type TaxAnswers = z.infer<typeof taxAnswersSchema>;

/** Un taux tel qu'il a été montré au dirigeant et confirmé par lui. */
export const confirmedRateSchema = z
  .object({
    tax: z.enum(TAX_KINDS),
    activityType: z.enum(ACTIVITY_TYPES),
    period: z.enum(PERIODS),
    rateBp: basisPointsSchema,
    effectiveFrom: isoDateSchema,
    verifiedOn: isoDateSchema,
    label: z.string().min(1).max(300),
    sourceUrl: z.string().url().startsWith("https://").max(500),
  })
  .strict();
export type ConfirmedRate = z.infer<typeof confirmedRateSchema>;

export const CANNOT_CONFIRM_REASONS = ["VAT_UNKNOWN", "NO_RATES_FOR_TERRITORY", "ACTIVITY_START_REQUIRED"] as const;
export type CannotConfirmReason = (typeof CANNOT_CONFIRM_REASONS)[number];
export type RateSelection = { status: "OK"; rates: ConfirmedRate[] } | { status: "CANNOT_CONFIRM"; reason: CannotConfirmReason };

const toConfirmed = (r: TaxRate): ConfirmedRate => ({
  tax: r.tax,
  activityType: r.activityType,
  period: r.period,
  rateBp: r.rateBp!,
  effectiveFrom: r.effectiveFrom,
  verifiedOn: r.verifiedOn,
  label: r.label,
  sourceUrl: r.sourceUrl,
});

const DISPLAY_ORDER: readonly TaxKind[] = ["URSSAF_MICRO", "CFP_MICRO", "VL_MICRO", "TVA"];

const cannot = (reason: CannotConfirmReason): RateSelection => ({ status: "CANNOT_CONFIRM", reason });

/**
 * Taux qui s'appliquent au dirigeant à une date, d'après ses réponses. Aucun taux n'est deviné :
 * un taux attendu mais absent de la table empêche la confirmation.
 */
export function selectRates(rates: readonly TaxRate[], answers: TaxAnswers, date: string): RateSelection {
  const day = isoDateSchema.parse(date);
  const { territory } = answers;
  if (answers.chargesVat === "UNKNOWN") return cannot("VAT_UNKNOWN");
  const hasAny = rates.some((r) => r.territory === territory && findRate(rates, { tax: r.tax, territory, activityType: r.activityType, period: r.period, date: day }) !== null);
  if (!hasAny) return cannot("NO_RATES_FOR_TERRITORY");

  const out: TaxRate[] = [];
  if (answers.chargesVat === "YES") {
    const vatTypes = [...new Set(rates.filter((r) => r.tax === "TVA" && r.territory === territory).map((r) => r.activityType))];
    for (const activityType of vatTypes) {
      const r = findRate(rates, { tax: "TVA", territory, activityType, period: "ALL", date: day });
      if (r) out.push(r);
    }
    if (!out.some((r) => r.activityType === "NORMAL")) return cannot("NO_RATES_FOR_TERRITORY");
  }

  if (answers.isMicro) {
    let period: Period = "ALL";
    if (DOM_REDUCED_TERRITORIES.includes(territory)) {
      if (answers.activityStart === null) return cannot("ACTIVITY_START_REQUIRED");
      // Activité qui démarre plus tard : la période est celle de son début.
      const start = answers.activityStart < OLDEST_KNOWN_START ? OLDEST_KNOWN_START : answers.activityStart;
      period = urssafPeriod(territory, start, start > day ? start : day);
    }
    const wanted: [TaxKind, ActivityType, Period][] = [
      ["URSSAF_MICRO", answers.microActivity!, period],
      ["CFP_MICRO", answers.cfpCategory!, "ALL"],
    ];
    if (answers.secondMicroActivity) wanted.push(["URSSAF_MICRO", answers.secondMicroActivity, period]);
    if (answers.vlOption) {
      wanted.push(["VL_MICRO", answers.microActivity!, "ALL"]);
      if (answers.secondMicroActivity) wanted.push(["VL_MICRO", answers.secondMicroActivity, "ALL"]);
    }
    for (const [tax, activityType, p] of wanted) {
      const r = findRate(rates, { tax, territory, activityType, period: p, date: day });
      if (!r) return cannot("NO_RATES_FOR_TERRITORY");
      out.push(r);
    }
  }

  // Ordre d'affichage : cotisations, formation, impôt, puis TVA du taux le plus courant au plus rare.
  const rank = (r: TaxRate) => DISPLAY_ORDER.indexOf(r.tax);
  return { status: "OK", rates: out.sort((a, b) => rank(a) - rank(b) || b.rateBp! - a.rateBp!).map(toConfirmed) };
}

const key = (r: ConfirmedRate) => [r.tax, r.activityType, r.period, r.rateBp, r.effectiveFrom].join("|");

/** Mêmes taux (impôt, activité, période, valeur, date d'effet), sans tenir compte de l'ordre. */
export function sameRates(a: readonly ConfirmedRate[], b: readonly ConfirmedRate[]): boolean {
  if (a.length !== b.length) return false;
  const ka = a.map(key).sort();
  const kb = b.map(key).sort();
  return ka.every((k, i) => k === kb[i]);
}
