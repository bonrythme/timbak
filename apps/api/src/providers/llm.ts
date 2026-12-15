/**
 * Interface neutre du modèle de langage (T1.3, ADR-023) : le reste du code ne connaît pas le fournisseur.
 * Toujours en sortie structurée (schéma JSON imposé) ; le résultat est revalidé par l'appelant.
 */
/** Partie d'un message : texte, ou image passée en octets (T3.3, avis sur les pièces) ; le module du fournisseur la traduit. */
export type LlmContentPart = { type: "text"; text: string } | { type: "image"; mime: "image/jpeg" | "image/png"; data: Uint8Array };
export interface LlmMessage {
  role: "system" | "user" | "assistant";
  /** Texte seul (cas courant) ou parties texte et image (message `user` seulement). */
  content: string | LlmContentPart[];
}

/** Texte d'un message (les images sont ignorées) : pour les faux de développement et de test. */
export function messageText(m: LlmMessage): string {
  return typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "")).join("\n");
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
