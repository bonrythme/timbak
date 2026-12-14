import { createHash } from "node:crypto";
import { parseActionPayload, quoteAttachmentName, type ActionKind } from "@timbak/shared";
import type { EmailSender, SendResult } from "../providers/email.js";

/**
 * Registre des exécuteurs (T1.2, ADR-022) : un type d'action = une fonction, appelée seulement par le worker,
 * après validation du dirigeant et délai d'annulation écoulé. Le contenu est revalidé juste avant l'envoi.
 */
export interface ExecutorDeps {
  email: EmailSender;
  /** PDF signé d'un devis, relu en base dans l'entreprise de l'action (T2.2 étape 2). */
  loadQuotePdf?: (quoteId: string) => Promise<{ number: string; status: string; pdf: Uint8Array; sha256: string } | null>;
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
};

export async function executeAction(kind: ActionKind | (string & {}), payload: unknown, deps: ExecutorDeps, context: ExecutionContext): Promise<SendResult> {
  const executor = (executors as Record<string, Executor | undefined>)[kind];
  if (!executor) return { ok: false, outcome: "ERREUR" };
  return executor(payload, deps, context);
}
