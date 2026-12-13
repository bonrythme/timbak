import type { Llm, LlmResult } from "./llm.js";

/**
 * Seul point d'entrée vers Mistral AI (CLAUDE.md §8, ADR-015, ADR-023). Adresse européenne uniquement.
 * Documentation officielle consultée le 2026-12-13 :
 *  - inférence régionale : `https://api.eu.mistral.ai` (l'adresse par défaut ne garantit aucun lieu ; prix × 1,1) ;
 *  - sorties structurées : `response_format: { type: "json_schema", json_schema: { name, schema, strict: true } }`,
 *    résultat dans `choices[0].message.content`, consommation dans `usage.prompt_tokens` / `usage.completion_tokens`.
 * Aucun nouvel essai automatique, aucun corps d'erreur lu, aucun contenu journalisé.
 */
const MISTRAL_BASE_URL = "https://api.eu.mistral.ai/v1";
const TIMEOUT_MS = 30_000;

const headers = (apiKey: string) => ({ authorization: `Bearer ${apiKey}`, "content-type": "application/json", accept: "application/json" });
const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

export function createMistralLlm(o: { apiKey: string; model: string; fetchFn?: typeof fetch }): Llm {
  const fetchFn = o.fetchFn ?? fetch;
  return {
    model: o.model,
    async complete(req): Promise<LlmResult> {
      let res: Response;
      try {
        res = await fetchFn(`${MISTRAL_BASE_URL}/chat/completions`, {
          method: "POST",
          headers: headers(o.apiKey),
          signal: AbortSignal.timeout(TIMEOUT_MS),
          body: JSON.stringify({
            model: o.model,
            messages: req.messages,
            temperature: 0,
            max_tokens: req.maxTokens,
            response_format: { type: "json_schema", json_schema: { name: req.schemaName, schema: req.schema, strict: true } },
          }),
        });
      } catch {
        return { ok: false, reason: "INDISPONIBLE" };
      }
      if (res.status !== 200) {
        // Le corps n'est jamais lu : il pourrait reprendre le contenu envoyé.
        const refused = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
        return { ok: false, reason: refused ? "REFUS" : "INDISPONIBLE" };
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        return { ok: false, reason: "REPONSE_INVALIDE" };
      }
      const b = body as { choices?: { message?: { content?: unknown }; finish_reason?: unknown }[]; usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } };
      const usage = isCount(b.usage?.prompt_tokens) && isCount(b.usage?.completion_tokens) ? { inputTokens: b.usage.prompt_tokens, outputTokens: b.usage.completion_tokens } : undefined;
      const choice = b.choices?.[0];
      if (!usage || !choice || typeof choice.message?.content !== "string") return usage ? { ok: false, reason: "REPONSE_INVALIDE", usage } : { ok: false, reason: "REPONSE_INVALIDE" };
      if (choice.finish_reason !== "stop") return { ok: false, reason: "REPONSE_INVALIDE", usage };
      try {
        return { ok: true, json: JSON.parse(choice.message.content), usage };
      } catch {
        return { ok: false, reason: "REPONSE_INVALIDE", usage };
      }
    },
  };
}

/**
 * Vérifie au démarrage que le modèle choisi est bien servi par l'adresse européenne (les modèles varient par région).
 * `ABSENT` : réponse nette (modèle absent, clé refusée). `INJOIGNABLE` : panne, délai, surcharge — ne dit rien du modèle.
 */
export async function checkMistralModel(o: { apiKey: string; model: string; fetchFn?: typeof fetch }): Promise<"OK" | "ABSENT" | "INJOIGNABLE"> {
  const fetchFn = o.fetchFn ?? fetch;
  try {
    const res = await fetchFn(`${MISTRAL_BASE_URL}/models`, { headers: headers(o.apiKey), signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 401 || res.status === 403) return "ABSENT";
    if (res.status !== 200) return "INJOIGNABLE";
    const body = (await res.json()) as { data?: { id?: unknown; aliases?: unknown }[] };
    return (body.data ?? []).some((m) => m.id === o.model || (Array.isArray(m.aliases) && m.aliases.includes(o.model))) ? "OK" : "ABSENT";
  } catch {
    return "INJOIGNABLE";
  }
}
