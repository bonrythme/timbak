/**
 * Interface neutre du modèle de langage (T1.3, ADR-023) : le reste du code ne connaît pas le fournisseur.
 * Toujours en sortie structurée (schéma JSON imposé) ; le résultat est revalidé par l'appelant.
 */
export interface LlmMessage {
  role: "system" | "user" | "assistant";
  content: string;
}
export interface LlmRequest {
  messages: LlmMessage[];
  schemaName: string;
  schema: object;
  maxTokens: number;
}
export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
}
export type LlmResult =
  | { ok: true; json: unknown; usage: LlmUsage }
  | { ok: false; reason: "REFUS" | "INDISPONIBLE" | "REPONSE_INVALIDE"; usage?: LlmUsage };

export interface Llm {
  /** Identifiant du modèle (sert au tarif et au compteur). */
  model: string;
  complete(req: LlmRequest): Promise<LlmResult>;
}

/** Faux modèle pour les tests et `MISTRAL_MODE=fake` : rend les réponses prévues, dans l'ordre. */
export function createFakeLlm(script: unknown[], model = "mistral-small-latest"): Llm & { calls: LlmRequest[] } {
  const calls: LlmRequest[] = [];
  let i = 0;
  return {
    model,
    calls,
    async complete(req) {
      calls.push(req);
      const next = script[i++];
      if (next === undefined) return { ok: false, reason: "INDISPONIBLE" };
      if (typeof next === "object" && next !== null && "fakeFailure" in next) {
        return { ok: false, reason: (next as { fakeFailure: "REFUS" | "INDISPONIBLE" | "REPONSE_INVALIDE" }).fakeFailure, usage: { inputTokens: 100, outputTokens: 0 } };
      }
      return { ok: true, json: next, usage: { inputTokens: 100, outputTokens: 20 } };
    },
  };
}
