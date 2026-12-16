import { createHash } from "node:crypto";
import { invoiceAttachmentName, LINK_MARK, parseActionPayload, quoteAttachmentName, type ActionKind } from "@timbak/shared";
import type { EmailSender, SendResult } from "../providers/email.js";

/**
 * Registre des exécuteurs (T1.2, ADR-022) : un type d'action = une fonction, appelée seulement par le worker,
 * après validation du dirigeant et délai d'annulation écoulé. Le contenu est revalidé juste avant l'envoi.
 */
export interface ExecutorDeps {
  email: EmailSender;
  /** PDF signé d'un devis, relu en base dans l'entreprise de l'action (T2.2 étape 2). */
  loadQuotePdf?: (quoteId: string) => Promise<{ number: string; status: string; pdf: Uint8Array; sha256: string } | null>;
  /** PDF émis d'une facture ou d'un avoir, relu en base dans l'entreprise de l'action (T2.3). */
  loadInvoicePdf?: (invoiceId: string) => Promise<{ number: string; status: string; pdf: Uint8Array; sha256: string } | null>;
  /** État d'une facture relancée, relu juste avant l'envoi (T2.5) : reste à payer, exclusions (§ 4.1). */
  loadReminderState?: (invoiceId: string) => Promise<{ status: string; balanceCents: number; excluded: boolean } | null>;
  /** Octets d'une version d'un document signé (null si effacés), relus dans l'entreprise de l'action (T3.3). */
  loadDocumentFile?: (documentId: string, seq: number) => Promise<{ sha256: string; content: Uint8Array | null } | null>;
  /**
   * Lien de dépôt relu juste avant l'envoi (T3.3, ADR-042) : adresse du lien actif s'il est encore valable (null
   * sinon), dossier rangé, pièces encore à demander.
   */
  loadDepotState?: (folderId: string) => Promise<{ archived: boolean; linkId: string | null; url: string | null; openPieceIds: string[] } | null>;
  /** Coordonnées d'une demande entrante relues juste avant l'envoi (T4.1 PR 2b) ; null = demande effacée. */
  loadRequestContact?: (requestId: string) => Promise<{ email: string | null; confirmed: boolean; status: string } | null>;
}
/** Ce que le serveur ajoute au contenu validé (jamais modifiable par l'IA) : nom de l'entreprise, adresse de réponse. */
export interface ExecutionContext {
  fromName?: string | undefined;
  replyTo?: string | undefined;
}
const SENDABLE_STATUSES = new Set(["SIGNE", "ACCEPTE"]);
type Executor = (payload: unknown, deps: ExecutorDeps, context: ExecutionContext) => Promise<SendResult>;

const executors: Record<ActionKind, Executor> = {
  EMAIL: async (payload, deps, context) => {
    const parsed = parseActionPayload("EMAIL", payload);
    if (!parsed.ok) return { ok: false, outcome: "ERREUR" };
    return deps.email.sendEmail({ ...parsed.payload, ...context });
  },
  /**
   * Devis signé (ADR-027) : le PDF est relu en base au moment de l'envoi. Rien ne part si ce n'est plus exactement
   * le PDF validé par le dirigeant (empreinte enregistrée et empreinte recalculée), si le numéro diffère, ou si le
   * devis n'est plus signé ou accepté (refusé, annulé ou remplacé pendant le délai). Panne de lecture : rien ne part.
   */
  QUOTE_EMAIL: async (payload, deps, context) => {
    const parsed = parseActionPayload("QUOTE_EMAIL", payload);
    if (!parsed.ok || !deps.loadQuotePdf) return { ok: false, outcome: "ERREUR" };
    const p = parsed.payload;
    const doc = await deps.loadQuotePdf(p.quoteId).catch(() => null);
    if (!doc || !SENDABLE_STATUSES.has(doc.status) || doc.number !== p.quoteNumber || doc.sha256 !== p.pdfSha256) return { ok: false, outcome: "ERREUR" };
    if (createHash("sha256").update(doc.pdf).digest("hex") !== p.pdfSha256) return { ok: false, outcome: "ERREUR" };
    return deps.email.sendEmail({
      to: p.to,
      toName: p.toName,
      subject: p.subject,
      text: p.text,
      ...context,
      attachments: [{ name: quoteAttachmentName(p.quoteNumber), content: doc.pdf }],
    });
  },
  /**
   * Facture ou avoir émis (ADR-028), même contrôle que le devis : rien ne part si le PDF relu n'est plus exactement
   * celui validé (empreinte enregistrée et recalculée), si le numéro diffère ou si la pièce n'est pas émise.
   */
  INVOICE_EMAIL: async (payload, deps, context) => {
    const parsed = parseActionPayload("INVOICE_EMAIL", payload);
    if (!parsed.ok || !deps.loadInvoicePdf) return { ok: false, outcome: "ERREUR" };
    const p = parsed.payload;
    const doc = await deps.loadInvoicePdf(p.invoiceId).catch(() => null);
    if (!doc || doc.status !== "EMISE" || doc.number !== p.invoiceNumber || doc.sha256 !== p.pdfSha256) return { ok: false, outcome: "ERREUR" };
    if (createHash("sha256").update(doc.pdf).digest("hex") !== p.pdfSha256) return { ok: false, outcome: "ERREUR" };
    return deps.email.sendEmail({
      to: p.to,
      toName: p.toName,
      subject: p.subject,
      text: p.text,
      ...context,
      attachments: [{ name: invoiceAttachmentName(p.invoiceNumber), content: doc.pdf }],
    });
  },
  /**
   * Relance d'impayé (T2.5, ADR-035). Garde à l'envoi : facture toujours émise, reste à payer identique à celui du
   * message, ni payée, ni créditée, ni rejetée ou refusée par la plateforme, ni arrêtée ; PDF identique (empreinte).
   * Sinon rien ne part (ERREUR) et l'étape revient au passage suivant avec le montant du jour.
   */
  INVOICE_REMINDER: async (payload, deps, context) => {
    const parsed = parseActionPayload("INVOICE_REMINDER", payload);
    if (!parsed.ok || !deps.loadInvoicePdf || !deps.loadReminderState) return { ok: false, outcome: "ERREUR" };
    const p = parsed.payload;
    const state = await deps.loadReminderState(p.invoiceId).catch(() => null);
    if (!state || state.status !== "EMISE" || state.excluded || state.balanceCents !== p.balanceCents) return { ok: false, outcome: "ERREUR" };
    const doc = await deps.loadInvoicePdf(p.invoiceId).catch(() => null);
    if (!doc || doc.status !== "EMISE" || doc.number !== p.invoiceNumber || doc.sha256 !== p.pdfSha256) return { ok: false, outcome: "ERREUR" };
    if (createHash("sha256").update(doc.pdf).digest("hex") !== p.pdfSha256) return { ok: false, outcome: "ERREUR" };
    return deps.email.sendEmail({
      to: p.to,
      toName: p.toName,
      subject: p.subject,
      text: p.text,
      ...context,
      attachments: [{ name: invoiceAttachmentName(p.invoiceNumber), content: doc.pdf }],
    });
  },
  /**
   * Document importé puis signé (T3.3, ADR-041) : la version validée est relue au moment de l'envoi. Rien ne part si
   * ses octets ont été effacés ou s'ils ne sont plus exactement ceux validés (empreinte enregistrée et recalculée).
   */
  DOCUMENT_EMAIL: async (payload, deps, context) => {
    const parsed = parseActionPayload("DOCUMENT_EMAIL", payload);
    if (!parsed.ok || !deps.loadDocumentFile) return { ok: false, outcome: "ERREUR" };
    const p = parsed.payload;
    const file = await deps.loadDocumentFile(p.documentId, p.seq).catch(() => null);
    if (!file || !file.content || file.sha256 !== p.sha256) return { ok: false, outcome: "ERREUR" };
    if (createHash("sha256").update(file.content).digest("hex") !== p.sha256) return { ok: false, outcome: "ERREUR" };
    return deps.email.sendEmail({
      to: p.to,
      toName: p.toName,
      subject: p.subject,
      text: p.text,
      ...context,
      attachments: [{ name: p.fileName, content: file.content }],
    });
  },
  /**
   * Lien de dépôt (T3.3, ADR-042) : le repère du texte est remplacé par l'adresse seulement ici. Rien ne part si le
   * dossier est rangé, si le lien n'est plus celui validé (révoqué, renouvelé, expiré, secret changé) ou si les
   * pièces à demander ne sont plus exactement celles listées dans le message.
   */
  DEPOT_EMAIL: async (payload, deps, context) => {
    const parsed = parseActionPayload("DEPOT_EMAIL", payload);
    if (!parsed.ok || !deps.loadDepotState) return { ok: false, outcome: "ERREUR" };
    const p = parsed.payload;
    const state = await deps.loadDepotState(p.folderId).catch(() => null);
    if (!state || state.archived || state.linkId !== p.linkId || !state.url) return { ok: false, outcome: "ERREUR" };
    const open = [...state.openPieceIds].sort();
    const listed = [...p.pieceIds].sort();
    if (open.length === 0 || open.length !== listed.length || open.some((id, i) => id !== listed[i])) return { ok: false, outcome: "ERREUR" };
    return deps.email.sendEmail({ to: p.to, toName: p.toName, subject: p.subject, text: p.text.replace(LINK_MARK, state.url), ...context });
  },
  /**
   * Réponse à une demande entrante (T4.1 PR 2b, ADR-045) : rien ne part si la demande a été effacée, ou si l'email
   * confirmé du client n'est plus celui validé (corrigé pendant le délai). Le créneau a été revérifié à [Valider].
   */
  REQUEST_REPLY: async (payload, deps, context) => {
    const parsed = parseActionPayload("REQUEST_REPLY", payload);
    if (!parsed.ok || !deps.loadRequestContact) return { ok: false, outcome: "ERREUR" };
    const p = parsed.payload;
    const contact = await deps.loadRequestContact(p.requestId).catch(() => null);
    // Demande ignorée entre la validation et l'envoi (relecture Fable) : rien ne part.
    if (!contact || !contact.confirmed || contact.status === "IGNOREE" || contact.email?.toLowerCase() !== p.to.toLowerCase()) return { ok: false, outcome: "ERREUR" };
    return deps.email.sendEmail({ to: p.to, toName: p.toName, subject: p.subject, text: p.text, ...context });
  },
};

export async function executeAction(kind: ActionKind | (string & {}), payload: unknown, deps: ExecutorDeps, context: ExecutionContext): Promise<SendResult> {
  const executor = (executors as Record<string, Executor | undefined>)[kind];
  if (!executor) return { ok: false, outcome: "ERREUR" };
  return executor(payload, deps, context);
}
