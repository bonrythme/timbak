import { z } from "zod";

/** Territoires fiscaux (ADR-005). En V1, seuls FR_METRO et REUNION ont des taux. */
export const TERRITORIES = ["FR_METRO", "REUNION", "GUADELOUPE", "MARTINIQUE", "GUYANE", "MAYOTTE"] as const;
/** TVA ; cotisations sociales, formation professionnelle et versement libératoire du micro-entrepreneur. */
export const TAX_KINDS = ["TVA", "URSSAF_MICRO", "CFP_MICRO", "VL_MICRO"] as const;
/** `ALL` : cas général. `DOM_P*` : périodes du micro-entrepreneur outre-mer selon l'ancienneté. */
export const PERIODS = ["ALL", "DOM_P1", "DOM_P2", "DOM_P3"] as const;

const MICRO_ACTIVITIES = ["VENTE", "SERVICES_BIC", "LIBERAL_BNC", "LIBERAL_CIPAV"] as const;
/** Codes autorisés pour chaque impôt (colonne `activity_type` d'ADR-005). */
export const ACTIVITY_TYPES_BY_TAX = {
  TVA: ["NORMAL", "INTERMEDIAIRE", "REDUIT", "PARTICULIER", "DOM_1_75", "DOM_1_05"],
  URSSAF_MICRO: MICRO_ACTIVITIES,
  VL_MICRO: MICRO_ACTIVITIES,
  CFP_MICRO: ["ARTISAN", "COMMERCANT", "LIBERAL"],
} as const;
export const ACTIVITY_TYPES = [...new Set(Object.values(ACTIVITY_TYPES_BY_TAX).flat())] as [ActivityType, ...ActivityType[]];

export type Territory = (typeof TERRITORIES)[number];
export type TaxKind = (typeof TAX_KINDS)[number];
export type Period = (typeof PERIODS)[number];
export type ActivityType = (typeof ACTIVITY_TYPES_BY_TAX)[TaxKind][number];

/** Date calendaire `AAAA-MM-JJ`, sans heure ni fuseau, qui existe vraiment (pas de 30 février). */
export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "date attendue au format AAAA-MM-JJ")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "date inexistante");

/** Points de base : 850 = 8,50 %. */
export const basisPointsSchema = z.number().int().min(0).max(10_000);

export const territorySchema = z.enum(TERRITORIES);

export const taxRateSchema = z
  .object({
    tax: z.enum(TAX_KINDS),
    territory: territorySchema,
    activityType: z.enum(ACTIVITY_TYPES),
    period: z.enum(PERIODS),
    effectiveFrom: isoDateSchema,
    /** `null` : ce taux ne s'applique plus à partir de `effectiveFrom`. */
    rateBp: basisPointsSchema.nullable(),
    label: z.string().min(1),
    sourceUrl: z.string().url().startsWith("https://"),
    verifiedOn: isoDateSchema,
  })
  .refine((r) => (ACTIVITY_TYPES_BY_TAX[r.tax] as readonly string[]).includes(r.activityType), "code d'activité incompatible avec l'impôt");

export type TaxRate = z.infer<typeof taxRateSchema>;

export const taxRatesQuerySchema = z.object({ territory: territorySchema, date: isoDateSchema });

/** Réponse de `GET /tax-rates` : seulement les taux en vigueur à la date demandée. */
export const taxRatesResponseSchema = z.object({
  territory: territorySchema,
  date: isoDateSchema,
  rates: z.array(
    z.object({
      tax: z.enum(TAX_KINDS),
      activityType: z.enum(ACTIVITY_TYPES),
      period: z.enum(PERIODS),
      rateBp: basisPointsSchema,
      effectiveFrom: isoDateSchema,
      label: z.string(),
    }),
  ),
});
export type TaxRatesResponse = z.infer<typeof taxRatesResponseSchema>;
