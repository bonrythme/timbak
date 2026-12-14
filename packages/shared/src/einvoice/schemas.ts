import { z } from "zod";
import { isoDateSchema } from "../tax-rates/schemas.js";
import { RECEIVED_STATES, REFUSAL_REASON_KEYS, STATUS_KINDS, type RefusalReason } from "./states.js";

/*
 * Requêtes et réponses des routes « Factures électroniques » et « Factures reçues » (T2.4 étape 3a, ADR-032).
 * Dirigeant seulement : le salarié reçoit 403 et aucune donnée.
 */

const cents = z.number().int().min(-100_000_000_000).max(100_000_000_000);
const plainNote = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((s) => !/[\u0000-\u001f\u007f-\u009f]/.test(s), "caractère de contrôle");

export const CONNECTION_STATES = ["AUCUN", "EN_VERIFICATION", "NON_INSCRIT", "ACTIF", "A_RECONNECTER", "DEBRANCHE"] as const;
export type EinvoiceConnectionState = (typeof CONNECTION_STATES)[number];

export const einvoiceStatusSchema = z.object({
  state: z.enum(CONNECTION_STATES),
  activatedAt: z.string().nullable(),
  lastSyncAt: z.string().nullable(),
  toReview: z.number().int().min(0),
  /** Activation possible ? Sinon, pourquoi (SIRET à compléter, déjà activée ailleurs…). */
  canActivate: z.boolean(),
  blockedReason: z.string().nullable(),
});
export type EinvoiceStatusDto = z.infer<typeof einvoiceStatusSchema>;

export const activationResponseSchema = z.object({ url: z.string().url() });
export type ActivationResponse = z.infer<typeof activationResponseSchema>;

export const REQUEST_STATES = ["EN_ATTENTE", "ANNULEE", "ENVOYEE", "REFUSEE_PAR_PLATEFORME", "INCERTAINE"] as const;

export const receivedInvoiceSummarySchema = z.object({
  id: z.string().uuid(),
  sellerName: z.string().nullable(),
  number: z.string().nullable(),
  issueDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  totalTtcCents: cents.nullable(),
  isCreditNote: z.boolean(),
  amountsToCheck: z.boolean(),
  state: z.enum(RECEIVED_STATES),
  receivedAt: z.string(),
  /** Dernière demande d'envoi de statut (en attente, incertaine, refusée…), pour l'affichage. */
  request: z.object({ id: z.string().uuid(), kind: z.enum(STATUS_KINDS), state: z.enum(REQUEST_STATES) }).nullable(),
});
export type ReceivedInvoiceSummaryDto = z.infer<typeof receivedInvoiceSummarySchema>;

export const receivedInvoiceListSchema = z.object({ invoices: z.array(receivedInvoiceSummarySchema) });
export type ReceivedInvoiceListDto = z.infer<typeof receivedInvoiceListSchema>;

export const receivedInvoiceDetailSchema = receivedInvoiceSummarySchema.extend({
  sellerSiren: z.string().nullable(),
  currency: z.string().nullable(),
  totalHtCents: cents.nullable(),
  totalVatCents: cents.nullable(),
  vat: z.array(z.object({ rateBp: z.number().int(), baseCents: cents, vatCents: cents })),
  /** Le déblocage d'un envoi incertain est possible (une actualisation a eu lieu depuis, sans notre statut). */
  canUnblock: z.boolean(),
});
export type ReceivedInvoiceDetailDto = z.infer<typeof receivedInvoiceDetailSchema>;

export const statusRequestBodySchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("VALIDEE") }).strict(),
    z.object({ kind: z.literal("PAYEE"), paidOn: isoDateSchema }).strict(),
    z.object({ kind: z.literal("REFUSEE"), reason: z.enum(REFUSAL_REASON_KEYS as [RefusalReason, ...RefusalReason[]]), note: plainNote.nullable().optional() }).strict(),
  ]);
export type StatusRequestBody = z.infer<typeof statusRequestBodySchema>;

export const statusRequestResponseSchema = z.object({ requestId: z.string().uuid(), executeAt: z.string() });
export type StatusRequestResponse = z.infer<typeof statusRequestResponseSchema>;

/* « Mes déclarations » (T2.4 étape 3c, ADR-034) : dirigeant seulement. Montants = ceux calculés et envoyés par Timbak. */
export const REPORTS_STATES = ["AVANT_DEPART", "A_JOUR", "BLOQUE", "RYTHME_TVA", "TERRITOIRE", "NON_BRANCHE"] as const;
/** Ce qui bloque : un envoi refusé par la plateforme (à réessayer), un refus récent de l'administration, un retard. */
export const REPORTS_BLOCKERS = ["REFUS_PLATEFORME", "REFUS_ADMINISTRATION", "EN_RETARD"] as const;
export const REPORT_REVIEW_REASONS = ["ETRANGER", "PROFESSIONNEL", "TYPE_A_PRECISER", "CODE_POSTAL_A_COMPLETER", "MONTANTS_A_VERIFIER"] as const;
export const reportsOverviewSchema = z.object({
  state: z.enum(REPORTS_STATES),
  blockedBy: z.enum(REPORTS_BLOCKERS).nullable(),
  startsOn: isoDateSchema,
  periods: z.array(
    z.object({
      start: isoDateSchema,
      end: isoDateSchema,
      salesCents: z.number().int(),
      paymentsCents: z.number().int(),
      status: z.enum(["EN_COURS", "TRANSMISE", "REFUSEE_ADMINISTRATION"]),
      sendWindow: z.object({ from: isoDateSchema, to: isoDateSchema }).nullable(),
      transmittedOn: isoDateSchema.nullable(),
    }),
  ),
  toReview: z.array(z.object({ invoiceId: z.string().uuid(), number: z.string(), reason: z.enum(REPORT_REVIEW_REASONS) })),
  /** Réponse brute de la plateforme jamais renvoyée (revue I7) : gardée en base et au journal. */
  refusedReports: z.array(z.object({ id: z.string().uuid() })),
});
export type ReportsOverviewDto = z.infer<typeof reportsOverviewSchema>;
