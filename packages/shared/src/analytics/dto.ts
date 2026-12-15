import { z } from "zod";
import { TERRITORIES } from "../tax-rates/schemas.js";
import { COUNTED_CATEGORIES } from "../expenses/categories.js";

/*
 * T2.6 étape 1 (ADR-036) — réponses des routes d'analyse (dirigeant seul). Aucun prix d'achat unitaire n'y figure.
 */
const isoDate = z.iso.date();
export const analyticsPeriodQuerySchema = z.object({ from: isoDate, to: isoDate }).strict();

const period = z.object({ kind: z.enum(["MOIS", "TRIMESTRE"]), start: isoDate, end: isoDate }).strict();
const cents = z.number().int();
const bpOrNull = z.number().int().nullable();
const nature = z.enum(["BIEN", "SERVICE"]);
const natureTotals = z.object({ salesCents: cents, coveredCents: cents, marginCents: cents }).strict();

export const activityFiguresDtoSchema = z
  .object({
    period,
    inProgress: z.boolean(),
    sold: z
      .object({
        htCents: cents,
        ttcCents: cents,
        previousHtCents: cents,
        change: z.union([z.object({ kind: z.literal("BP"), bp: z.number().int() }).strict(), z.object({ kind: z.literal("NOUVEAU") }).strict(), z.null()]),
        comparison: period,
      })
      .strict(),
    cashedTtcCents: cents,
    clients: z
      .object({
        rows: z.array(z.object({ key: z.string(), name: z.string(), htCents: cents }).strict()),
        others: z.object({ count: z.number().int(), htCents: cents }).strict().nullable(),
        withoutInvoiceHtCents: cents,
        top3ShareBp: bpOrNull,
        concentrationAlert: z.boolean(),
      })
      .strict(),
    items: z
      .object({
        rows: z.array(
          z
            .object({
              key: z.string(),
              label: z.string(),
              nature,
              salesCents: cents,
              coveredCents: cents,
              marginCents: cents.nullable(),
              estimated: z.boolean(),
              missing: z.enum(["NON_RENSEIGNE", "UNITE_DIFFERENTE"]).nullable(),
            })
            .strict(),
        ),
        byNature: z.object({ BIEN: natureTotals, SERVICE: natureTotals }).strict(),
        linesTotalCents: cents,
        coveredCents: cents,
        estimatedCents: cents,
        marginCents: cents,
        marginRateBp: bpOrNull,
        coverageBp: bpOrNull,
        estimatedBp: bpOrNull,
        top: z.object({ label: z.string(), marginCents: cents.nullable() }).strict().nullable(),
        differsFromSold: z.boolean(),
      })
      .strict(),
    quotes: z.object({ signed: z.number().int(), accepted: z.number().int(), refused: z.number().int(), pending: z.number().int(), rateBp: bpOrNull }).strict(),
    collection: z.object({ avgDays: z.number().int().nullable(), count: z.number().int() }).strict(),
    months: z
      .array(z.object({ period, soldHtCents: cents, cashedTtcCents: cents, marginCents: cents, coverageBp: bpOrNull, expensesCents: cents, afterAllCents: cents, incomplete: z.boolean() }).strict())
      .length(12),
    dropAlert: z.boolean(),
    expenses: z
      .object({
        hasSources: z.boolean(),
        byCategory: z.array(z.object({ category: z.enum(COUNTED_CATEGORIES as [string, ...string[]]), cents, changeBp: bpOrNull, rising: z.boolean() }).strict()),
        directCents: cents,
        totalCents: cents,
        afterDirectCents: cents,
        afterAllCents: cents,
        toClassify: z.object({ count: z.number().int(), cents }).strict(),
        vatUnknownCents: cents,
      })
      .strict(),
  })
  .strict();

export const analyticsProfileDtoSchema = z
  .object({ territory: z.enum(TERRITORIES), isMicro: z.boolean(), chargesVat: z.boolean(), hasAccountant: z.boolean() })
  .strict();

export const analyticsDtoSchema = z.object({ figures: activityFiguresDtoSchema, profile: analyticsProfileDtoSchema }).strict();
export type AnalyticsDto = z.infer<typeof analyticsDtoSchema>;

export const insightsStatusSchema = z.enum(["OK", "BUDGET", "INDISPONIBLE", "PAS_DE_CONSTAT", "VIDE", "EN_COURS"]);
export type InsightsStatus = z.infer<typeof insightsStatusSchema>;
