import { z } from "zod";
import { territorySchema } from "../tax-rates/schemas.js";
import { signatureInfoSchema } from "../signature/schemas.js";
import { pastDateSchema } from "./tax-profile.js";
import { companyMemorySchema } from "./company-memory.js";
import { normalizeSiret } from "./siret.js";
import { CANNOT_CONFIRM_REASONS, confirmedRateSchema, DECLARATION_RHYTHMS, storedTaxAnswersSchema, taxAnswersSchema } from "./tax-profile.js";
import { NAF_NOMENCLATURES, TRADE_PACKS } from "./trade-pack.js";

export const siretSchema = z
  .string()
  .max(30)
  .transform((v, ctx) => {
    const s = normalizeSiret(v);
    if (s === null) {
      ctx.addIssue({ code: "custom", message: "SIRET invalide" });
      return z.NEVER;
    }
    return s;
  });

export const siretQuerySchema = z.object({ siret: siretSchema });

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    // eslint-disable-next-line no-control-regex
    .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), "caractère interdit");
export const IDENTITY_SOURCES = ["SIRENE", "MANUAL"] as const;

/** Identité confirmée par le dirigeant (annuaire officiel ou saisie). */
export const companyIdentitySchema = z
  .object({
    siret: siretSchema.nullable(),
    legalName: text(200),
    addressLine1: text(200),
    addressLine2: z
      .string()
      .trim()
      .max(200)
      // eslint-disable-next-line no-control-regex
      .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), "caractère interdit")
      .nullable()
      .transform((v) => (v === "" ? null : v)),
    postalCode: z.string().regex(/^\d{5}$/),
    city: text(100),
    legalFormCode: z.string().regex(/^\d{4}$/),
    nafCode: z.string().regex(/^\d{2}\.?\d{2}[A-Z]$/).nullable(),
    nafNomenclature: z.enum(NAF_NOMENCLATURES).nullable(),
    source: z.enum(IDENTITY_SOURCES),
  })
  .strict()
  .refine((i) => (i.nafCode === null) === (i.nafNomenclature === null), "code d'activité et nomenclature vont ensemble");
export type CompanyIdentity = z.infer<typeof companyIdentitySchema>;

export const LOOKUP_STATUSES = ["FOUND", "MASKED", "CLOSED", "NOT_FOUND", "UNAVAILABLE"] as const;
export type LookupStatus = (typeof LOOKUP_STATUSES)[number];

/** Champs d'identité que l'annuaire a pu donner (tous facultatifs). */
export const partialIdentitySchema = z
  .object({
    siret: z.string(),
    legalName: z.string(),
    addressLine1: z.string(),
    addressLine2: z.string().nullable(),
    postalCode: z.string(),
    city: z.string(),
    legalFormCode: z.string(),
    nafCode: z.string(),
    nafNomenclature: z.enum(NAF_NOMENCLATURES),
  })
  .partial()
  .strict();
export type PartialIdentity = z.infer<typeof partialIdentitySchema>;

export const lookupResponseSchema = z.object({
  status: z.enum(LOOKUP_STATUSES),
  identity: partialIdentitySchema.nullable(),
  suggestedTerritory: territorySchema.nullable(),
  suggestedActivityStart: pastDateSchema.nullable(),
  suggestedTradePack: z.enum(TRADE_PACKS).nullable(),
});
export type LookupResponse = z.infer<typeof lookupResponseSchema>;

export const tradePackRequestSchema = z.object({ tradePack: z.enum(TRADE_PACKS) }).strict();

export const taxPreviewResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("OK"), rates: z.array(confirmedRateSchema), isCorsica: z.boolean() }),
  z.object({ status: z.literal("CANNOT_CONFIRM"), reason: z.enum(CANNOT_CONFIRM_REASONS), isCorsica: z.boolean() }),
]);
export type TaxPreviewResponse = z.infer<typeof taxPreviewResponseSchema>;

export const taxConfirmRequestSchema = z.object({ answers: taxAnswersSchema, rates: z.array(confirmedRateSchema).max(50) }).strict();
export type TaxConfirmRequest = z.infer<typeof taxConfirmRequestSchema>;

export const accountantRequestSchema = z.object({ hasAccountant: z.boolean() }).strict();

export const ONBOARDING_STEPS = ["IDENTITY", "TRADE_PACK", "TAXES", "ACCOUNTANT", "MEMORY", "SIGNATURE"] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const onboardingStateSchema = z.object({
  completed: z.boolean(),
  nextStep: z.enum(ONBOARDING_STEPS).nullable(),
  identity: companyIdentitySchema.nullable(),
  tradePack: z.enum(TRADE_PACKS).nullable(),
  taxes: z.object({ answers: storedTaxAnswersSchema, rates: z.array(confirmedRateSchema), confirmedAt: z.string() }).nullable(),
  taxesStale: z.boolean(),
  /** T2.4 : micro-entrepreneur sans rythme de déclaration (confirmation d'avant T2.4) : carte « Complétez vos taux ». */
  taxesIncomplete: z.boolean(),
  /** T2.4 3c : rythme de la TVA (vide en franchise et tant qu'il n'est pas donné). */
  vatPeriod: z.enum(DECLARATION_RHYTHMS).nullable(),
  /** Entreprise qui facture la TVA sans rythme : carte « Précisez votre rythme de TVA », aucune déclaration ne part. */
  vatPeriodMissing: z.boolean(),
  hasAccountant: z.boolean().nullable(),
  memory: companyMemorySchema.nullable(),
  /** Bouton « Remplir à partir de 2 anciennes factures » disponible (ADR-024). */
  memoryImport: z.boolean(),
  /** Signature active (jamais l'image). */
  signature: signatureInfoSchema.nullable(),
});
export type OnboardingState = z.infer<typeof onboardingStateSchema>;

/** « Vous déclarez votre TVA : chaque mois / chaque trimestre » (T2.4 3c). */
export const vatPeriodRequestSchema = z.object({ vatPeriod: z.enum(DECLARATION_RHYTHMS) }).strict();
export type VatPeriodRequest = z.infer<typeof vatPeriodRequestSchema>;
