import { parseActionPayload, type ActionKind } from "@timbak/shared";
import type { EmailSender, SendResult } from "../providers/email.js";

/**
 * Registre des exécuteurs (T1.2, ADR-022) : un type d'action = une fonction, appelée seulement par le worker,
 * après validation du dirigeant et délai d'annulation écoulé. Le contenu est revalidé juste avant l'envoi.
 */
export interface ExecutorDeps {
  email: EmailSender;
}
/** Ce que le serveur ajoute au contenu validé (jamais modifiable par l'IA) : nom de l'entreprise, adresse de réponse. */
export interface ExecutionContext {
  fromName?: string | undefined;
  replyTo?: string | undefined;
}
type Executor = (payload: unknown, deps: ExecutorDeps, context: ExecutionContext) => Promise<SendResult>;

const executors: Record<ActionKind, Executor> = {
  EMAIL: async (payload, deps, context) => {
    const parsed = parseActionPayload("EMAIL", payload);
    if (!parsed.ok) return { ok: false, outcome: "ERREUR" };
    return deps.email.sendEmail({ ...parsed.payload, ...context });
  },
};

export async function executeAction(kind: ActionKind, payload: unknown, deps: ExecutorDeps, context: ExecutionContext): Promise<SendResult> {
  const executor = (executors as Record<string, Executor | undefined>)[kind];
  if (!executor) return { ok: false, outcome: "ERREUR" };
  return executor(payload, deps, context);
}
