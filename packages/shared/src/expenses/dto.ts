import { z } from "zod";
import { RECEIVED_STATES } from "../einvoice/states.js";
import { COUNTED_CATEGORIES, EXPENSE_CATEGORIES, EXPENSE_SOURCES, NOT_EXPENSE_REASONS } from "./categories.js";

/*
 * T2.6 étape 2 (ADR-037) — entrées et réponses des routes « Mes frais » (dirigeant seul). Montants et taux entiers ;
 * tout montant compté est recalculé par le serveur.
 */
const isoDate = z.iso.date();
const cents = z.number().int();
const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]*$/u);
const category = z.enum(EXPENSE_CATEGORIES);
const notReason = z.enum(NOT_EXPENSE_REASONS);

const vatChoice = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("FACTURE") }).strict(),
  z.object({ mode: z.literal("TAUX"), rateBp: z.number().int().min(1).max(10_000) }).strict(),
  z.object({ mode: z.literal("MONTANT"), cents: z.number().int().min(0).max(10_000_000_000) }).strict(),
  z.object({ mode: z.literal("SANS_TVA") }).strict(),
  z.object({ mode: z.literal("NON_RECUPERABLE") }).strict(),
  z.object({ mode: z.literal("INCONNUE") }).strict(),
]);
export type VatChoiceInput = z.infer<typeof vatChoice>;

const reasonRule = (c: { category: string; notReason: string | null }) => (c.category === "PAS_UN_FRAIS") === (c.notReason !== null);
const classifyBase = z
  .object({
    category,
    notReason: notReason.nullable(),
    /** Vide : entreprise en franchise, ou « pas un frais ». */
    vat: vatChoice.nullable(),
    /** Montants d'une facture reçue illisible. */
    amounts: z
      .object({ ttcCents: z.number().int().min(0).max(10_000_000_000), htCents: z.number().int().min(0).max(10_000_000_000).nullable() })
      .strict()
      .refine((a) => a.htCents === null || a.htCents <= a.ttcCents, "HT au-dessus du TTC")
      .nullable(),
    suggestedBy: z.enum(["FOURNISSEUR", "MOTS", "AUCUN"]),
  })
  .strict();
export const classifyInputSchema = classifyBase.refine(reasonRule, "motif seulement pour « pas un frais »");
export type ClassifyInput = z.infer<typeof classifyInputSchema>;

export const entryInputSchema = z
  .object({
    spentOn: isoDate,
    supplier: text(120),
    label: text(200).nullable(),
    amountTtcCents: z.number().int().min(1).max(10_000_000_000),
    classification: classifyBase
      .refine(reasonRule, "motif seulement pour « pas un frais »")
      .refine((c) => c.vat?.mode !== "FACTURE" && c.amounts === null, "TVA de facture ou montants saisis interdits sur une saisie"),
  })
  .strict();
export type EntryInput = z.infer<typeof entryInputSchema>;

export const linkInputSchema = z.object({ bankLineId: z.uuid(), doc: z.object({ source: z.enum(["RECUE", "SAISIE"]), id: z.uuid() }).strict() }).strict();
export type LinkInput = z.infer<typeof linkInputSchema>;

export const expenseSourceParamSchema = z.object({ source: z.enum(EXPENSE_SOURCES), id: z.uuid() }).strict();

const vatOut = z.object({ mode: z.enum(["FACTURE", "TAUX", "MONTANT", "SANS_TVA", "NON_RECUPERABLE", "INCONNUE"]).nullable(), rateBp: cents.nullable(), cents: cents.nullable() }).strict();
export const expenseRowDtoSchema = z
  .object({
    key: z.string(),
    source: z.enum(EXPENSE_SOURCES),
    id: z.uuid(),
    on: isoDate,
    supplier: z.string().nullable(),
    label: z.string(),
    number: z.string().nullable(),
    ttcCents: cents.nullable(),
    isCreditNote: z.boolean(),
    receivedState: z.enum(RECEIVED_STATES).nullable(),
    status: z.enum(["A_CLASSER", "CLASSE", "PAS_UN_FRAIS", "AUTO"]),
    autoReason: z.enum(["COTISATIONS_TVA", "VENTES"]).nullable(),
    category: category.nullable(),
    notReason: notReason.nullable(),
    vat: vatOut.nullable(),
    countedCents: cents.nullable(),
    vatUnknown: z.boolean(),
    needsAmounts: z.boolean(),
    linkedBankLineId: z.uuid().nullable(),
    linkedBankOn: isoDate.nullable(),
    /** Sortie proposée au lien : clé du document (« RECUE:… » ou « SAISIE:… »). */
    underDoc: z.string().nullable(),
    linkProposal: z.object({ bankLineId: z.uuid(), on: isoDate, label: z.string(), amountCents: cents }).strict().nullable(),
    suggestion: z.object({ category, notReason: notReason.nullable(), by: z.enum(["FOURNISSEUR", "MOTS"]), safe: z.boolean(), vat: vatOut.nullable() }).strict().nullable(),
    /** Taux de TVA proposés à la date du frais (sortie ou saisie d'une entreprise à TVA). */
    vatRates: z.array(cents),
  })
  .strict();
export type ExpenseRowDto = z.infer<typeof expenseRowDtoSchema>;

export const expenseSummaryDtoSchema = z
  .object({
    byCategory: z.array(z.object({ category: z.enum(COUNTED_CATEGORIES as [string, ...string[]]), cents }).strict()),
    directCents: cents,
    totalCents: cents,
    toClassify: z.object({ count: z.number().int(), cents }).strict(),
    vatUnknownCents: cents,
  })
  .strict();

export const expenseRegisterDtoSchema = z
  .object({
    period: z.object({ kind: z.enum(["MOIS", "TRIMESTRE"]), start: isoDate, end: isoDate }).strict(),
    /** vatRates : taux de TVA à la fin de la période, pour la saisie rapide (le serveur revérifie à la date du frais). */
    profile: z.object({ chargesVat: z.boolean(), isMicro: z.boolean(), vatRates: z.array(cents) }).strict(),
    rows: z.array(expenseRowDtoSchema),
    summary: expenseSummaryDtoSchema,
  })
  .strict();
export type ExpenseRegisterDto = z.infer<typeof expenseRegisterDtoSchema>;
