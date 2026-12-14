import { z } from "zod";
import { LINE_NATURES } from "../invoices/constants.js";
import { isoDateSchema } from "../tax-rates/schemas.js";

/*
 * Requêtes et réponses des routes « Ma banque » (T2.4 étape 2, ADR-031). Dirigeant seulement : le salarié reçoit 403
 * et aucune donnée, il n'y a donc pas de schéma de sortie « terrain ».
 */

const cents = z.number().int().min(-10_000_000_000).max(10_000_000_000);
const posCents = z.number().int().min(1).max(10_000_000_000);
const plainText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !/[\u0000-\u001f\u007f-\u009f]/.test(s), "caractère de contrôle");

export const BANK_FORMATS = ["CSV", "OFX", "PDF"] as const;
/** Fichier de relevé : 5 Mo au plus (PDF compris), avant toute lecture. */
export const MAX_BANK_FILE_BYTES = 5 * 1024 * 1024;
/** Opérations par import : au-delà, l'aperçu refuse (importer une période plus courte). */
export const MAX_BANK_LINES = 5000;

export const csvMappingSchema = z
  .object({
    headerRow: z.number().int().min(0).max(50),
    date: z.number().int().min(0).max(100),
    label: z.number().int().min(0).max(100),
    amount: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("SIGNED"), col: z.number().int().min(0).max(100) }).strict(),
      z.object({ kind: z.literal("SPLIT"), debit: z.number().int().min(0).max(100), credit: z.number().int().min(0).max(100) }).strict(),
    ]),
    balance: z.number().int().min(0).max(100).nullable(),
  })
  .strict();

export const bankAccountInputSchema = z.object({ name: plainText(60), last4: z.string().regex(/^[0-9]{4}$/).nullable() }).strict();
export const bankAccountUpdateSchema = z.object({ name: plainText(60).optional(), csvMapping: csvMappingSchema.optional() }).strict();

const balanceSchema = z.object({ cents, on: isoDateSchema }).strict();
const periodSchema = z.object({ start: isoDateSchema, end: isoDateSchema }).strict();
export const bankLineSchema = z
  .object({
    operationOn: isoDateSchema,
    label: plainText(300),
    amountCents: cents.refine((v) => v !== 0, "montant nul"),
    bankRef: plainText(120).nullable(),
  })
  .strict();

/** Aperçu : le fichier tel quel (base64), le compte, et des réglages de colonnes s'ils viennent d'être choisis. */
export const importPreviewRequestSchema = z
  .object({
    accountId: z.uuid(),
    fileBase64: z.string().min(1).max(Math.ceil((MAX_BANK_FILE_BYTES * 4) / 3) + 4),
    mapping: csvMappingSchema.nullable().optional(),
  })
  .strict();

export const parseErrorSchema = z.object({ row: z.number().int().min(0), reason: z.enum(["DATE_ILLISIBLE", "MONTANT_ILLISIBLE", "MONTANT_NUL"]) }).strict();

export const importPreviewSchema = z
  .object({
    format: z.enum(BANK_FORMATS),
    /** Lignes lues (avant doublons), à renvoyer telles quelles à l'import (PDF : éventuellement corrigées). */
    lines: z.array(bankLineSchema),
    errors: z.array(parseErrorSchema),
    period: periodSchema.nullable(),
    /** Solde lu dans le fichier ; null : à demander (CSV sans colonne de solde). */
    balance: balanceSchema.nullable(),
    csv: z.object({ preview: z.array(z.array(z.string())), mapping: csvMappingSchema.nullable() }).strict().nullable(),
    pdf: z.object({ openingCents: cents, closingCents: cents, gapCents: cents }).strict().nullable(),
    newCount: z.number().int().min(0),
    skipped: z.array(z.object({ reason: z.enum(["DEJA_IMPORTEE", "JOUR_COUVERT"]), line: bankLineSchema }).strict()),
  })
  .strict();
export type ImportPreviewDto = z.infer<typeof importPreviewSchema>;

/** « Importer » : les lignes de l'aperçu ; le serveur refait le contrôle des soldes (PDF) et les doublons. */
export const importCommitRequestSchema = z
  .object({
    accountId: z.uuid(),
    format: z.enum(BANK_FORMATS),
    lines: z.array(bankLineSchema).max(MAX_BANK_LINES),
    /** OFX : période imprimée ; CSV : ignorée (première et dernière date) ; PDF : période imprimée. */
    period: periodSchema.nullable(),
    /** Solde lu ou saisi (CSV, OFX). */
    balance: balanceSchema.nullable(),
    /** PDF : soldes imprimés, pour le contrôle. */
    pdf: z.object({ openingCents: cents, closingCents: cents }).strict().nullable(),
    /** CSV : réglages de colonnes à retenir pour ce compte. */
    mapping: csvMappingSchema.nullable(),
  })
  .strict();
export type ImportCommitRequest = z.infer<typeof importCommitRequestSchema>;

export const matchChoiceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("PAIEMENT_CREE"), invoiceId: z.uuid(), amountCents: posCents }).strict(),
  z.object({ kind: z.literal("PAIEMENT_RELIE"), paymentId: z.uuid() }).strict(),
  z.object({ kind: z.literal("RECETTE_SANS_FACTURE"), nature: z.enum(LINE_NATURES) }).strict(),
  z.object({ kind: z.literal("URSSAF"), declarationId: z.uuid() }).strict(),
  z.object({ kind: z.literal("TVA"), paidUntil: isoDateSchema }).strict(),
  z.object({ kind: z.literal("IGNOREE") }).strict(),
]);
export type MatchChoiceDto = z.infer<typeof matchChoiceSchema>;

export const urssafPaidRequestSchema = z.object({ declarationId: z.uuid() }).strict();
export const vatPaidRequestSchema = z.object({ paidUntil: isoDateSchema }).strict();

const proposalSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("PAIEMENT_RELIE"), paymentId: z.uuid(), invoiceId: z.uuid(), invoiceNumber: z.string(), paidOn: isoDateSchema }).strict(),
  z
    .object({
      kind: z.literal("PAIEMENT_CREE"),
      reason: z.enum(["NUMERO", "MONTANT", "CLIENT"]),
      invoiceId: z.uuid(),
      invoiceNumber: z.string(),
      clientName: z.string(),
      restCents: cents,
      amountCents: cents,
    })
    .strict(),
  z.object({ kind: z.literal("RECETTE_SANS_FACTURE") }).strict(),
  z.object({ kind: z.literal("URSSAF"), declarationId: z.uuid().nullable(), start: isoDateSchema.nullable(), end: isoDateSchema.nullable() }).strict(),
  z.object({ kind: z.literal("TVA"), paidUntil: isoDateSchema }).strict(),
]);

const lineOut = { id: z.uuid(), accountId: z.uuid(), operationOn: isoDateSchema, label: z.string(), amountCents: cents };

export const toMatchListSchema = z.object({
  lines: z.array(z.object({ ...lineOut, proposal: proposalSchema.nullable() }).strict()),
  /** Factures ouvertes (pour « Autre facture… ») et périodes URSSAF déclarées non payées (pour choisir la période). */
  openInvoices: z.array(z.object({ id: z.uuid(), number: z.string(), clientName: z.string(), restCents: cents }).strict()),
  unpaidUrssaf: z.array(z.object({ declarationId: z.uuid(), start: isoDateSchema, end: isoDateSchema, totalCents: cents }).strict()),
  micro: z.boolean(),
  franchise: z.boolean(),
  matched: z.array(
    z.object({ ...lineOut, matchId: z.uuid(), kind: z.enum(["PAIEMENT_CREE", "PAIEMENT_RELIE", "RECETTE_SANS_FACTURE", "URSSAF", "TVA", "IGNOREE"]), invoiceNumber: z.string().nullable() }).strict(),
  ),
});
export type ToMatchListDto = z.infer<typeof toMatchListSchema>;

export const bankAccountsSchema = z
  .object({
    accounts: z.array(z.object({ id: z.uuid(), name: z.string(), last4: z.string().nullable(), csvMapping: csvMappingSchema.nullable(), balance: balanceSchema.nullable() }).strict()),
    /** Lecture des relevés PDF disponible (sinon le choix PDF est caché). */
    pdfReading: z.boolean(),
  })
  .strict();
export type BankAccountsDto = z.infer<typeof bankAccountsSchema>;

export const bankImportsSchema = z.array(
  z.object({ id: z.uuid(), accountId: z.uuid(), format: z.enum(BANK_FORMATS), periodStart: isoDateSchema, periodEnd: isoDateSchema, lineCount: z.number().int(), balance: balanceSchema.nullable(), createdAt: z.string() }).strict(),
);
export type BankImportsDto = z.infer<typeof bankImportsSchema>;

export const availableSchema = z
  .object({
    available: z.object({ bankCents: cents, asOf: isoDateSchema, urssafCents: cents, vatCents: cents.nullable(), availableCents: cents, stale: z.boolean() }).strict().nullable(),
    urssaf: z
      .object({
        cents,
        declaredCents: cents,
        estimatedCents: cents,
        rateMissing: z.boolean(),
        periods: z.array(
          z
            .object({ start: isoDateSchema, end: isoDateSchema, declarationId: z.uuid().nullable(), declaredCents: cents.nullable(), estimatedCents: cents, rateMissing: z.boolean(), paid: z.boolean() })
            .strict(),
        ),
      })
      .strict()
      .nullable(),
    vat: z.object({ cents, paidUntil: isoDateSchema.nullable() }).strict().nullable(),
    /** « Déjà payé » et « TVA payée jusqu'au » notés sans opération de relevé, annulables. */
    marks: z.array(
      z.object({ matchId: z.uuid(), kind: z.enum(["URSSAF", "TVA"]), paidUntil: isoDateSchema.nullable(), start: isoDateSchema.nullable(), end: isoDateSchema.nullable() }).strict(),
    ),
    toMatchCount: z.number().int().min(0),
  })
  .strict();
export type AvailableResponseDto = z.infer<typeof availableSchema>;
