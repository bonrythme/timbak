import { z } from "zod";
import { LINE_NATURES, PAYMENT_METHODS } from "../invoices/constants.js";
import { docOptText } from "../quotes/schemas.js";
import { ACTIVITY_TYPES, isoDateSchema, territorySchema } from "../tax-rates/schemas.js";
import { THRESHOLD_ACTIVITIES, THRESHOLD_KINDS } from "./thresholds-data.js";

/*
 * Requêtes et réponses des routes « Mes chiffres » (T2.4, ADR-030). Dirigeant seulement : le salarié reçoit 403 et
 * aucune donnée, il n'y a donc pas de schéma de sortie « terrain ».
 */

const MICRO_ACTIVITIES = ["VENTE", "SERVICES_BIC", "LIBERAL_BNC", "LIBERAL_CIPAV"] as const;
const cents = z.number().int();
const posCents = z.number().int().min(1).max(10_000_000_000);

/** « Ajouter une recette sans facture » ou « Rembourser un client ». */
export const receiptInputSchema = z
  .object({
    kind: z.enum(["RECETTE", "REMBOURSEMENT"]),
    receivedOn: isoDateSchema,
    amountCents: posCents,
    method: z.enum(PAYMENT_METHODS),
    nature: z.enum(LINE_NATURES),
    clientLabel: docOptText(120),
    invoiceId: z.uuid().nullable(),
    reference: docOptText(60),
    /** T2.4 3c : taux de TVA d'une recette sans facture, obligatoire quand l'entreprise facture la TVA, interdit sinon. */
    vatBp: z.number().int().min(0).max(10_000).nullable().default(null),
  })
  .strict();
export type ReceiptInputDto = z.infer<typeof receiptInputSchema>;

/** « J'ai déclaré » : seulement la période ; les montants sont recalculés par le serveur. */
export const declarationRequestSchema = z.object({ periodStart: isoDateSchema }).strict();

const ledgerRowSchema = z.object({
  id: z.uuid(),
  source: z.enum(["PAIEMENT", "RECETTE", "REMBOURSEMENT"]),
  date: isoDateSchema,
  amountCents: cents,
  method: z.enum(PAYMENT_METHODS),
  invoiceId: z.uuid().nullable(),
  nature: z.enum(LINE_NATURES).nullable(),
  clientLabel: z.string().nullable(),
  reference: z.string().nullable(),
  baseCents: cents,
  byNature: z.object({ BIEN: cents, SERVICE: cents }),
  invoiceNumber: z.string().nullable(),
  cancelsId: z.uuid().nullable(),
  cancellable: z.boolean(),
});
const ledgerTotalSchema = z.object({ key: z.string(), amountCents: cents, baseCents: cents });
export const ledgerDtoSchema = z.object({
  year: z.number().int(),
  rows: z.array(ledgerRowSchema),
  months: z.array(ledgerTotalSchema),
  quarters: z.array(ledgerTotalSchema),
  total: ledgerTotalSchema,
});
export type LedgerDtoOut = z.infer<typeof ledgerDtoSchema>;

const periodSchema = z.object({ start: isoDateSchema, end: isoDateSchema, dueOn: isoDateSchema });
export const declarationFiguresSchema = z.object({
  caByActivity: z.array(z.object({ activity: z.enum(MICRO_ACTIVITIES), exactCents: cents, roundedEuros: z.number().int() })),
  contributions: z.array(
    z.object({
      kind: z.enum(["URSSAF_MICRO", "CFP_MICRO", "VL_MICRO"]),
      activity: z.enum(ACTIVITY_TYPES),
      rateBp: z.number().int(),
      baseCents: cents,
      amountCents: cents,
      roundedEuros: z.number().int(),
    }),
  ),
  totalCents: cents,
  totalEuros: z.number().int(),
});
const missingRateSchema = z.object({ error: z.literal("TAUX_MANQUANT"), tax: z.enum(["URSSAF_MICRO", "CFP_MICRO", "VL_MICRO"]), activity: z.enum(ACTIVITY_TYPES), date: isoDateSchema });
export const declarationDtoSchema = z.object({
  period: periodSchema,
  figures: z.union([declarationFiguresSchema, missingRateSchema]),
  firstDelay: z.boolean(),
  ended: z.boolean(),
  declared: z.object({ declaredOn: isoDateSchema, figures: declarationFiguresSchema }).nullable(),
  changedSinceDeclared: z.boolean(),
  undeclared: z.array(periodSchema),
});
export type DeclarationDtoOut = z.infer<typeof declarationDtoSchema>;

export const thresholdsDtoSchema = z.object({
  year: z.number().int(),
  chargesVat: z.boolean(),
  gauges: z.array(
    z.object({
      family: z.enum(["TVA", "MICRO"]),
      scope: z.enum(["GLOBAL", "SERVICES"]),
      cumulCents: cents,
      baseLimitCents: cents.nullable(),
      majoreLimitCents: cents.nullable(),
      ratioBp: z.number().int().nullable(),
      estimatedOn: isoDateSchema.nullable(),
      level: z.enum(["OK", "PROCHE", "DEPASSE_BASE", "DEPASSE_MAJORE"]),
      unavailable: z.enum(["NON_APPLICABLE", "SEUIL_INCONNU"]).nullable(),
    }),
  ),
  thresholds: z.array(
    z.object({
      kind: z.enum(THRESHOLD_KINDS),
      territory: territorySchema,
      activity: z.enum(THRESHOLD_ACTIVITIES),
      effectiveFrom: isoDateSchema,
      amountCents: cents,
      label: z.string(),
      sourceUrl: z.string(),
      verifiedOn: isoDateSchema,
    }),
  ),
  lastYearExceeded: z.array(
    z.object({ family: z.enum(["TVA", "MICRO"]), scope: z.enum(["GLOBAL", "SERVICES"]), level: z.enum(["DEPASSE_BASE", "DEPASSE_MAJORE"]) }),
  ),
});
export type ThresholdsDtoOut = z.infer<typeof thresholdsDtoSchema>;
