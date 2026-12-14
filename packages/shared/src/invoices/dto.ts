import { z } from "zod";
import { VAT_CATEGORIES } from "../catalog/schemas.js";
import { clientDtoSchema, rateTotalSchema } from "../quotes/schemas.js";
import { lastEmailSchema } from "../quotes/sending.js";
import { STOCK_UNITS } from "../stock/units.js";
import { INVOICE_KINDS, INVOICE_STATES, INVOICE_STATUSES, LINE_NATURES, OPERATION_NATURES, PAYMENT_METHODS } from "./constants.js";
import { ISSUE_BLOCKERS } from "./schemas.js";

/** Réponses de lecture des factures (T2.3). Réservées au dirigeant : le salarié n'a aucune route. */

const cents = z.number().int();

/** Rappels non bloquants de l'aperçu, en ambre. */
export const ISSUE_REMINDERS = ["TAUX_CHANGE_DEPUIS_DEVIS", "SIREN_MANQUANT", "LIGNE_A_ZERO"] as const;
export type IssueReminder = (typeof ISSUE_REMINDERS)[number];

export const invoiceLineDtoSchema = z
  .object({
    id: z.uuid(),
    catalogItemId: z.uuid().nullable(),
    creditedLineId: z.uuid().nullable(),
    label: z.string(),
    unit: z.enum(STOCK_UNITS),
    qtyMilli: z.number().int(),
    unitPriceCents: cents,
    vatCategory: z.enum(VAT_CATEGORIES),
    nature: z.enum(LINE_NATURES),
    backToStock: z.boolean(),
    /** Brouillon : taux du jour des travaux (null si inconnu) ; émise : taux figé. */
    vatBp: z.number().int().nullable(),
    lineTotalCents: cents,
    /** Facture émise : quantité encore créditable ; sinon null. */
    creditableQtyMilli: z.number().int().nullable(),
    /** L'article est suivi en stock (case « Revient en stock » de l'avoir). */
    stocked: z.boolean(),
  })
  .strict();
export type InvoiceLineDto = z.infer<typeof invoiceLineDtoSchema>;

export const invoicePaymentDtoSchema = z
  .object({
    id: z.uuid(),
    paidOn: z.string(),
    method: z.enum(PAYMENT_METHODS),
    amountCents: cents,
    note: z.string().nullable(),
    /** Ce paiement a été annulé (une ligne d'annulation existe). */
    cancelled: z.boolean(),
    createdAt: z.string(),
  })
  .strict();
export type InvoicePaymentDto = z.infer<typeof invoicePaymentDtoSchema>;

const linkSchema = z.object({ id: z.uuid(), number: z.string().nullable() }).strict();

export const invoiceDetailDtoSchema = z
  .object({
    id: z.uuid(),
    kind: z.enum(INVOICE_KINDS),
    status: z.enum(INVOICE_STATUSES),
    number: z.string().nullable(),
    /** Facture émise : état calculé à la lecture ; brouillon et avoir : null. */
    state: z.enum(INVOICE_STATES).nullable(),
    client: clientDtoSchema.nullable(),
    quote: linkSchema.nullable(),
    creditedInvoice: linkSchema.nullable(),
    correctsInvoice: linkSchema.nullable(),
    site: z.string().nullable(),
    operationDate: z.string().nullable(),
    purchaseOrder: z.string().nullable(),
    paymentDays: z.number().int(),
    note: z.string().nullable(),
    lines: z.array(invoiceLineDtoSchema),
    chargesVat: z.boolean(),
    vatKnown: z.boolean(),
    byRate: z.array(rateTotalSchema),
    totalHtCents: cents,
    totalVatCents: cents,
    totalTtcCents: cents,
    issuedOn: z.string().nullable(),
    dueOn: z.string().nullable(),
    operationNature: z.enum(OPERATION_NATURES).nullable(),
    issueBlockers: z.array(z.enum(ISSUE_BLOCKERS)),
    reminders: z.array(z.enum(ISSUE_REMINDERS)),
    creditedTtcCents: cents,
    paidCents: cents,
    balanceCents: cents,
    payments: z.array(invoicePaymentDtoSchema),
    creditNotes: z.array(z.object({ id: z.uuid(), number: z.string(), issuedOn: z.string(), totalTtcCents: cents }).strict()),
    hasPdf: z.boolean(),
    lastEmail: lastEmailSchema.nullable(),
    updatedAt: z.string(),
  })
  .strict();
export type InvoiceDetailDto = z.infer<typeof invoiceDetailDtoSchema>;

export const invoiceListItemDtoSchema = z
  .object({
    id: z.uuid(),
    kind: z.enum(INVOICE_KINDS),
    status: z.enum(INVOICE_STATUSES),
    number: z.string().nullable(),
    state: z.enum(INVOICE_STATES).nullable(),
    clientName: z.string().nullable(),
    totalTtcCents: cents,
    issuedOn: z.string().nullable(),
    dueOn: z.string().nullable(),
    /** Date du dernier paiement (état « Payée »). */
    paidOn: z.string().nullable(),
    creditedInvoiceNumber: z.string().nullable(),
    /** Avoir qui annule entièrement cette facture (état « Annulée par avoir »). */
    cancelledBy: z.string().nullable(),
    updatedAt: z.string(),
  })
  .strict();
export type InvoiceListItemDto = z.infer<typeof invoiceListItemDtoSchema>;
export const invoiceListDtoSchema = z.object({ invoices: z.array(invoiceListItemDtoSchema) }).strict();

export const invoiceSettingsDtoSchema = z
  .object({
    paymentDays: z.number().int(),
    latePenaltyText: z.string(),
    discountText: z.string(),
    vatNumber: z.string().nullable(),
    vatNumberConfirmed: z.boolean(),
    /** Numéro calculé à partir du SIREN de l'entreprise, à confirmer (jamais utilisé sans confirmation). */
    proposedVatNumber: z.string().nullable(),
    shareCapitalCents: z.number().int().nullable(),
    registration: z.string().nullable(),
    vatOnDebits: z.boolean(),
    approvedCenter: z.boolean(),
    /** Le numéro de départ de l'année peut encore être réglé. */
    counterStartOpen: z.boolean(),
    counterYear: z.number().int(),
  })
  .strict();
export type InvoiceSettingsDto = z.infer<typeof invoiceSettingsDtoSchema>;

/** Ce que l'écran « Envoyer la facture » affiche avant toute modification (la demande reprend `quoteEmailRequestSchema`). */
export const invoiceEmailDraftSchema = z
  .object({
    invoiceNumber: z.string(),
    to: z.string(),
    toName: z.string().nullable(),
    subject: z.string(),
    text: z.string(),
    totalTtcCents: z.number().int().min(0),
    attachmentName: z.string(),
  })
  .strict();
export type InvoiceEmailDraft = z.infer<typeof invoiceEmailDraftSchema>;
