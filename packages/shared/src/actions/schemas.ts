import { z } from "zod";
import { LINK_MARK } from "../folders/depot-email.js";
import { ACTION_STATUSES } from "./transitions.js";

/** Délai d'annulation après « Valider » (CLAUDE.md §6, ADR-010). Unique constante, jamais réglable. */
export const CANCEL_WINDOW_MS = 5000;
/** Une action « en cours » depuis plus longtemps devient « envoi non confirmé » (jamais renvoyée seule). */
export const STUCK_EXECUTING_MS = 600_000;
/** Une action validée dont le réveil n'est pas venu depuis plus longtemps est replanifiée. */
export const LOST_WAKEUP_MS = 60_000;

export const ACTION_KINDS = ["EMAIL", "QUOTE_EMAIL", "INVOICE_EMAIL", "INVOICE_REMINDER", "DOCUMENT_EMAIL", "DEPOT_EMAIL", "REQUEST_REPLY"] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];
export const ACTION_OUTCOMES = ["REFUSE", "ERREUR", "INCERTAIN"] as const;
export type ActionOutcome = (typeof ACTION_OUTCOMES)[number];

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const CONTROL_EXCEPT_LINES = /[\u0000-\u0008\u000b-\u001f\u007f]/;
const line = (max: number) =>
  z
    .string()
    .max(max)
    .refine((v) => v.trim().length > 0, "vide")
    .refine((v) => !CONTROL.test(v), "caractère interdit");

export const emailSubjectSchema = line(200);
export const emailTextSchema = z
  .string()
  .max(20_000)
  .refine((v) => v.trim().length > 0, "vide")
  .refine((v) => !CONTROL_EXCEPT_LINES.test(v), "caractère interdit");

/** Contenu exact d'un email à valider. Le texte est du texte brut : jamais interprété comme du HTML. */
export const emailPayloadSchema = z
  .object({
    to: z.email().max(254),
    toName: line(100).optional(),
    subject: emailSubjectSchema,
    text: emailTextSchema,
  })
  .strict();
export type EmailPayload = z.infer<typeof emailPayloadSchema>;

/**
 * Envoi d'un devis signé (T2.2 étape 2, ADR-027). Le PDF n'est pas recopié ici : l'exécuteur le relit en base
 * et refuse d'envoyer si son empreinte n'est plus `pdfSha256`. Jamais proposé à l'IA (aucun outil).
 */
export const quoteEmailPayloadSchema = z
  .object({
    quoteId: z.uuid(),
    quoteNumber: z.string().regex(/^D-\d{4}-\d{4,}$/),
    pdfSha256: z.string().regex(/^[0-9a-f]{64}$/),
    totalTtcCents: z.number().int().min(0),
    to: z.email().max(254),
    toName: line(100).optional(),
    subject: emailSubjectSchema,
    text: emailTextSchema,
  })
  .strict();
export type QuoteEmailPayload = z.infer<typeof quoteEmailPayloadSchema>;

/** Nom de la pièce jointe d'un devis envoyé. */
export function quoteAttachmentName(quoteNumber: string): string {
  return `Devis-${quoteNumber}.pdf`;
}

/**
 * Envoi d'une facture ou d'un avoir émis (T2.3, ADR-028), copie de QUOTE_EMAIL : l'exécuteur relit le PDF émis et
 * refuse d'envoyer si son empreinte n'est plus `pdfSha256`. Jamais proposé à l'IA (aucun outil).
 */
export const invoiceEmailPayloadSchema = z
  .object({
    invoiceId: z.uuid(),
    invoiceNumber: z.string().regex(/^[FA]-\d{4}-\d{4,}$/),
    pdfSha256: z.string().regex(/^[0-9a-f]{64}$/),
    totalTtcCents: z.number().int().min(0),
    to: z.email().max(254),
    toName: line(100).optional(),
    subject: emailSubjectSchema,
    text: emailTextSchema,
  })
  .strict();
export type InvoiceEmailPayload = z.infer<typeof invoiceEmailPayloadSchema>;

/** Nom de la pièce jointe d'une facture (F-…) ou d'un avoir (A-…) envoyé. */
export function invoiceAttachmentName(invoiceNumber: string): string {
  return `${invoiceNumber.startsWith("A-") ? "Avoir" : "Facture"}-${invoiceNumber}.pdf`;
}

/**
 * Relance d'une facture impayée (T2.5, ADR-035) : préparée par le passage horaire, jamais par l'IA. L'exécuteur
 * relit le PDF émis (empreinte `pdfSha256`) et refuse d'envoyer si le reste à payer n'est plus `balanceCents`.
 * Seuls `subject` et `text` s'ajustent (exception à ADR-027).
 */
export const invoiceReminderPayloadSchema = z
  .object({
    invoiceId: z.uuid(),
    invoiceNumber: z.string().regex(/^F-\d{4}-\d{4,}$/),
    step: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    pdfSha256: z.string().regex(/^[0-9a-f]{64}$/),
    balanceCents: z.number().int().min(1),
    dueOn: z.iso.date(),
    to: z.email().max(254),
    toName: line(100).optional(),
    subject: emailSubjectSchema,
    text: emailTextSchema,
  })
  .strict();
export type InvoiceReminderPayload = z.infer<typeof invoiceReminderPayloadSchema>;

/**
 * Envoi d'un document importé puis signé (T3.3, ADR-041). Le PDF n'est pas recopié : l'exécuteur relit la version
 * `seq` et refuse d'envoyer si ses octets sont effacés ou si leur empreinte n'est plus `sha256`. Jamais proposé à l'IA.
 */
// eslint-disable-next-line no-control-regex
const FILE_NAME_UNSAFE = /[\u0000-\u001f\u007f"\\/;]/;
export const documentEmailPayloadSchema = z
  .object({
    documentId: z.uuid(),
    seq: z.number().int().min(0),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    fileName: z
      .string()
      .min(5)
      .max(120)
      .refine((v) => v.endsWith(".pdf") && !FILE_NAME_UNSAFE.test(v), "nom de fichier interdit"),
    to: z.email().max(254),
    toName: line(100).optional(),
    subject: emailSubjectSchema,
    text: emailTextSchema,
  })
  .strict();
export type DocumentEmailPayload = z.infer<typeof documentEmailPayloadSchema>;

/** Nombre de repères `[lien du dossier]` dans un texte (exactement un attendu). */
export function linkMarkCount(text: string): number {
  return text.split(LINK_MARK).length - 1;
}

/**
 * Envoi du lien de dépôt d'un dossier (T3.3 étape 2, ADR-042). Exception à ADR-022 : le texte garde le repère
 * `[lien du dossier]`, remplacé par l'adresse seulement à l'envoi (et à l'écran du dirigeant) ; l'adresse n'est
 * jamais écrite en base. `linkId` et `pieceIds` sont figés et revérifiés par l'exécuteur. Jamais proposé à l'IA.
 */
export const depotEmailPayloadSchema = z
  .object({
    folderId: z.uuid(),
    linkId: z.uuid(),
    variant: z.enum(["LIEN", "RELANCE"]),
    step: z.union([z.literal(1), z.literal(2)]).optional(),
    pieceIds: z.array(z.uuid()).min(1).max(30),
    to: z.email().max(254),
    toName: line(100).optional(),
    subject: emailSubjectSchema,
    text: emailTextSchema.refine((v) => linkMarkCount(v) === 1, "repère du lien manquant"),
  })
  .strict();
export type DepotEmailPayload = z.infer<typeof depotEmailPayloadSchema>;

/**
 * Réponse à une demande entrante (T4.1 étape 2, PR 2b, ADR-045). Texte proposé par le code (créneau calculé, ou question
 * filtrée), retouchable par le dirigeant **avant** la mise « À valider », figé ensuite (pas dans `ADJUSTABLE_KINDS` :
 * le texte est lié au créneau). Le créneau (heure locale pour l'écran, instants pour la revérification) est revérifié
 * à la validation ; pris → `409 CRENEAU_PRIS`. Jamais proposé à l'IA (aucun outil).
 */
export const requestReplySlotSchema = z
  .object({
    date: z.iso.date(),
    debut: z.string().regex(/^\d{2}:\d{2}$/),
    fin: z.string().regex(/^\d{2}:\d{2}$/),
    jours: z.number().int().min(2).max(60).optional(),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime(),
  })
  .strict();
export type RequestReplySlot = z.infer<typeof requestReplySlotSchema>;
export const requestReplyPayloadSchema = z
  .object({
    requestId: z.uuid(),
    to: z.email().max(254),
    toName: line(100).optional(),
    subject: emailSubjectSchema,
    text: emailTextSchema,
    slot: requestReplySlotSchema.nullable(),
  })
  .strict();
export type RequestReplyPayload = z.infer<typeof requestReplyPayloadSchema>;

/** Types d'action dont le dirigeant peut ajuster l'objet et le texte. */
export const ADJUSTABLE_KINDS = ["EMAIL", "INVOICE_REMINDER", "DEPOT_EMAIL"] as const satisfies readonly ActionKind[];

export const actionPayloadSchemas = {
  EMAIL: emailPayloadSchema,
  QUOTE_EMAIL: quoteEmailPayloadSchema,
  INVOICE_EMAIL: invoiceEmailPayloadSchema,
  INVOICE_REMINDER: invoiceReminderPayloadSchema,
  DOCUMENT_EMAIL: documentEmailPayloadSchema,
  DEPOT_EMAIL: depotEmailPayloadSchema,
  REQUEST_REPLY: requestReplyPayloadSchema,
} as const satisfies Record<ActionKind, z.ZodType>;
export type ActionPayloadOf<K extends ActionKind> = z.infer<(typeof actionPayloadSchemas)[K]>;
export type ActionPayload = ActionPayloadOf<ActionKind>;

/** Ce que voit le dirigeant (jamais renvoyé à un salarié). */
const actionDtoBase = {
  id: z.uuid(),
  payloadSha256: z.string().regex(/^[0-9a-f]{64}$/),
  status: z.enum(ACTION_STATUSES),
  executeAt: z.string().nullable(),
  outcome: z.enum(ACTION_OUTCOMES).nullable(),
  createdAt: z.string(),
};
export const pendingActionDtoSchema = z.discriminatedUnion("kind", [
  z.object({ ...actionDtoBase, kind: z.literal("EMAIL"), payload: emailPayloadSchema }).strict(),
  z.object({ ...actionDtoBase, kind: z.literal("QUOTE_EMAIL"), payload: quoteEmailPayloadSchema }).strict(),
  z.object({ ...actionDtoBase, kind: z.literal("INVOICE_EMAIL"), payload: invoiceEmailPayloadSchema }).strict(),
  z.object({ ...actionDtoBase, kind: z.literal("INVOICE_REMINDER"), payload: invoiceReminderPayloadSchema }).strict(),
  z.object({ ...actionDtoBase, kind: z.literal("DOCUMENT_EMAIL"), payload: documentEmailPayloadSchema }).strict(),
  /** `linkUrl` : adresse du lien calculée à la lecture ; null = lien plus valable (pas de bouton [Valider]). */
  z.object({ ...actionDtoBase, kind: z.literal("DEPOT_EMAIL"), payload: depotEmailPayloadSchema, linkUrl: z.string().nullable() }).strict(),
  z.object({ ...actionDtoBase, kind: z.literal("REQUEST_REPLY"), payload: requestReplyPayloadSchema }).strict(),
]);
export type PendingActionDto = z.infer<typeof pendingActionDtoSchema>;

export const actionListSchema = z.object({ toApprove: z.array(pendingActionDtoSchema), failed: z.array(pendingActionDtoSchema) }).strict();
export type ActionList = z.infer<typeof actionListSchema>;
export const approveRequestSchema = z.object({ payloadSha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
export const approveResponseSchema = z.object({ executeAt: z.string() }).strict();
export const adjustRequestSchema = z.object({ subject: emailSubjectSchema, text: emailTextSchema }).strict();
export const ACTION_ERRORS = ["CONTENU_MODIFIE", "DEJA_TRAITEE", "TROP_TARD", "ENVOI_INDISPONIBLE", "INTROUVABLE", "LIEN_MANQUANT"] as const;
export type ActionError = (typeof ACTION_ERRORS)[number];
