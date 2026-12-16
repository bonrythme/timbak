import { z } from "zod";
import { VAT_CATEGORIES } from "../catalog/schemas.js";
import { docOptText, docText } from "../quotes/schemas.js";
import { QUOTE_LIMITS } from "../quotes/limits.js";
import { STOCK_UNITS, isWholeForUnit } from "../stock/units.js";
import { isoDateSchema } from "../tax-rates/schemas.js";
import { INVOICE_LIMITS, LINE_NATURES, PAYMENT_METHODS } from "./constants.js";
import { DEPOSIT_MODES } from "./deposit.js";

/** Requêtes des factures (T2.3, ADR-028). Les DTO de lecture sont dans `dto.ts`. */

const paymentDays = z.number().int().min(0).max(INVOICE_LIMITS.maxPaymentDays);

export const invoiceLineInputSchema = z
  .object({
    catalogItemId: z.uuid().nullable(),
    label: docText(1, 200),
    unit: z.enum(STOCK_UNITS),
    qtyMilli: z.number().int().min(QUOTE_LIMITS.minQtyMilli).max(QUOTE_LIMITS.maxQtyMilli),
    unitPriceCents: z.number().int().min(0).max(QUOTE_LIMITS.maxUnitPriceCents),
    vatCategory: z.enum(VAT_CATEGORIES),
    nature: z.enum(LINE_NATURES),
  })
  .strict()
  .refine((l) => isWholeForUnit(l.qtyMilli, l.unit), { message: "nombre entier attendu pour cette unité", path: ["qtyMilli"] });
export type InvoiceLineInput = z.infer<typeof invoiceLineInputSchema>;

/** Brouillon de facture (enregistrement automatique, dernier enregistrement gagnant — ADR-008). Le devis d'origine n'est pas modifiable ici. */
export const invoiceDraftInputSchema = z
  .object({
    clientId: z.uuid().nullable(),
    quoteId: z.uuid().nullable().optional(),
    site: docOptText(300, true),
    operationDate: isoDateSchema.nullable(),
    purchaseOrder: docOptText(60),
    paymentDays,
    note: docOptText(1_000, true),
    lines: z.array(invoiceLineInputSchema).max(QUOTE_LIMITS.maxLines),
  })
  .strict();
export type InvoiceDraftInput = z.infer<typeof invoiceDraftInputSchema>;

/**
 * Brouillon de facture d'acompte (T2.3 étape 2) : comment le montant est choisi. `DEVIS` = acompte prévu au devis ;
 * `POURCENTAGE` = points de base du TTC du devis ; `MONTANT` = centimes TTC. Les lignes sont calculées par le serveur.
 */
export const depositDraftInputSchema = z
  .object({
    mode: z.enum(DEPOSIT_MODES),
    value: z.number().int().min(1).max(INVOICE_LIMITS.maxPaymentCents).nullable(),
    operationDate: isoDateSchema.nullable(),
    paymentDays,
    note: docOptText(1_000, true),
  })
  .strict()
  .refine((d) => (d.mode === "DEVIS" ? d.value === null : d.value !== null), { message: "valeur attendue selon le mode", path: ["value"] })
  .refine((d) => d.mode !== "POURCENTAGE" || (d.value ?? 0) <= 10_000, { message: "pourcentage entre 0,01 % et 100 %", path: ["value"] });
export type DepositDraftInput = z.infer<typeof depositDraftInputSchema>;

export const VAT_NUMBER_PATTERN = /^FR[0-9A-Z]{2}[0-9]{9}$/;

export const invoiceSettingsSchema = z
  .object({
    paymentDays,
    latePenaltyText: docText(1, 300),
    discountText: docText(1, 200),
    vatNumber: z
      .string()
      .transform((v) => v.replace(/\s/g, "").toUpperCase())
      .pipe(z.union([z.literal(""), z.string().regex(VAT_NUMBER_PATTERN)]))
      .nullable()
      .transform((v) => (v ? v : null)),
    vatNumberConfirmed: z.boolean(),
    shareCapitalCents: z.number().int().min(1).max(INVOICE_LIMITS.maxShareCapitalCents).nullable(),
    registration: docOptText(120),
    vatOnDebits: z.boolean(),
    approvedCenter: z.boolean(),
  })
  .strict()
  .refine((s) => !s.vatNumberConfirmed || s.vatNumber !== null, { message: "numéro de TVA manquant", path: ["vatNumber"] });
export type InvoiceSettings = z.infer<typeof invoiceSettingsSchema>;
export const DEFAULT_INVOICE_SETTINGS: InvoiceSettings = Object.freeze({
  paymentDays: 30,
  latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal",
  discountText: "néant",
  vatNumber: null,
  vatNumberConfirmed: false,
  shareCapitalCents: null,
  registration: null,
  vatOnDebits: false,
  approvedCenter: false,
});

/** Ce que le dirigeant a vu à l'aperçu : l'émission est refusée (`FACTURE_CHANGEE`) si l'un des deux a changé. */
export const issueRequestSchema = z.object({ updatedAt: z.iso.datetime(), totalTtcCents: z.number().int().min(0) }).strict();
export type IssueRequest = z.infer<typeof issueRequestSchema>;

export const creditNoteRequestSchema = z
  .object({
    mode: z.enum(["TOUT", "LIGNES"]),
    lines: z
      .array(z.object({ lineId: z.uuid(), qtyMilli: z.number().int().min(1).max(QUOTE_LIMITS.maxQtyMilli), backToStock: z.boolean() }).strict())
      .max(QUOTE_LIMITS.maxLines)
      .optional(),
    /** « Toute la facture » : les articles reviennent-ils en stock ? (ignoré en mode lignes). */
    backToStock: z.boolean().optional(),
    reason: docOptText(300),
  })
  .strict()
  .refine((r) => r.mode === "TOUT" || (r.lines !== undefined && r.lines.length > 0), { message: "au moins une ligne", path: ["lines"] })
  .refine((r) => !r.lines || new Set(r.lines.map((l) => l.lineId)).size === r.lines.length, { message: "ligne en double", path: ["lines"] });
export type CreditNoteRequest = z.infer<typeof creditNoteRequestSchema>;

export const paymentRequestSchema = z
  .object({ paidOn: isoDateSchema, method: z.enum(PAYMENT_METHODS), amountCents: z.number().int().min(1).max(INVOICE_LIMITS.maxPaymentCents) })
  .strict();
export type PaymentRequest = z.infer<typeof paymentRequestSchema>;

/** Dernier numéro de facture déjà émis cette année par un autre outil (réglé une seule fois). */
export const counterStartSchema = z.object({ lastNumber: z.number().int().min(0).max(999_999) }).strict();

export const ISSUE_BLOCKERS = ["CLIENT_ANONYMISE", "CLIENT_INCOMPLET", "TVA_NUMERO_MANQUANT", "CAPITAL_MANQUANT", "TAUX_NON_CONFIRMES", "AUCUNE_LIGNE", "DATE_TRAVAUX_INVALIDE", "IDENTITE_MANQUANTE", "ACOMPTE_NON_PREVU", "ACOMPTE_TROP_GRAND", "ACOMPTES_SUPERIEURS"] as const;
export type IssueBlocker = (typeof ISSUE_BLOCKERS)[number];

export const INVOICE_ERRORS = [
  "INTROUVABLE",
  "PAS_UN_BROUILLON",
  "PAS_UNE_FACTURE_EMISE",
  "FACTURE_CHANGEE",
  "QUANTITE_TROP_GRANDE",
  "RIEN_A_CREDITER",
  "DEVIS_DEJA_FACTURE",
  "DEVIS_PAS_ACCEPTE",
  "NUMEROTATION_DEJA_COMMENCEE",
  "FACTURE_EXISTE",
  "CLIENT_INTROUVABLE",
  "ARTICLE_INTROUVABLE",
  "TOTAL_TROP_GRAND",
  "PAIEMENT_INTROUVABLE",
  "PAIEMENT_DEJA_ANNULE",
  "SOLDE_DEJA_EMIS",
  "ACOMPTE_DEJA_DEDUIT",
  "AVOIR_TOTAL_SEULEMENT",
  ...ISSUE_BLOCKERS,
] as const;
export type InvoiceError = (typeof INVOICE_ERRORS)[number];
