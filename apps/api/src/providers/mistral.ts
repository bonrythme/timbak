import type { DocumentReader, DocumentReadResult } from "./document-reader.js";
import type { Llm, LlmMessage, LlmResult } from "./llm.js";

/**
 * Seul point d'entrée vers Mistral AI (CLAUDE.md §8, ADR-015, ADR-023). Adresse européenne uniquement.
 * Documentation officielle consultée le 2026-12-13 :
 *  - inférence régionale : `https://api.eu.mistral.ai` (l'adresse par défaut ne garantit aucun lieu ; prix × 1,1) ;
 *  - sorties structurées : `response_format: { type: "json_schema", json_schema: { name, schema, strict: true } }`,
 *    résultat dans `choices[0].message.content`, consommation dans `usage.prompt_tokens` / `usage.completion_tokens`.
 *  - lecture de document (ADR-024) : `POST /v1/ocr`, PDF en ligne `document_url: "data:application/pdf;base64,…"`
 *    (sans l'API Files, absente de l'adresse UE), `pages` (base 0), `document_annotation_format` (json_schema strict),
 *    réponse imposée dans `document_annotation` (chaîne JSON), pages lues dans `usage_info.pages_processed`.
 *  - vision (docs.mistral.ai « Vision », consultée le 15/12/2026) : contenu en parties, image en
 *    `{ type: "image_url", image_url: "data:image/jpeg;base64,…" }` (chaîne), JPEG ou PNG, 10 Mo et 8 images au plus.
 * Aucun nouvel essai automatique (sauf lecture de document : un seul, page 0, si les pages demandées sont refusées),
 * aucun corps d'erreur lu, aucun contenu journalisé.
 */
const MISTRAL_BASE_URL = "https://api.eu.mistral.ai/v1";
const TIMEOUT_MS = 30_000;

const headers = (apiKey: string) => ({ authorization: `Bearer ${apiKey}`, "content-type": "application/json", accept: "application/json" });
const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/** Seul endroit qui traduit une image en partie `image_url` de Mistral. */
function toMistralMessage(m: LlmMessage): object {
  if (typeof m.content === "string") return { role: m.role, content: m.content };
  return {
    role: m.role,
    content: m.content.map((p) => (p.type === "text" ? { type: "text", text: p.text } : { type: "image_url", image_url: `data:${p.mime};base64,${Buffer.from(p.data).toString("base64")}` })),
  };
}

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
            messages: req.messages.map(toMistralMessage),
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
 * Lecture de document. Le texte des pages (`pages[].markdown`) est ignoré : il contient les données du client.
 * Toute erreur HTTP → INDISPONIBLE (rien à corriger côté dirigeant ; les 3 questions restent disponibles).
 */
export function createMistralDocumentReader(o: { apiKey: string; model: string; fetchFn?: typeof fetch; timeoutMs?: number }): DocumentReader {
  const fetchFn = o.fetchFn ?? fetch;
  return {
    model: o.model,
    async read(req): Promise<DocumentReadResult> {
      const send = (pages: number[]) =>
        fetchFn(`${MISTRAL_BASE_URL}/ocr`, {
          method: "POST",
          headers: headers(o.apiKey),
          signal: AbortSignal.timeout(o.timeoutMs ?? 60_000),
          body: JSON.stringify({
            model: o.model,
            document: { type: "document_url", document_url: `data:application/pdf;base64,${Buffer.from(req.pdf).toString("base64")}` },
            pages,
            include_image_base64: false,
            document_annotation_format: { type: "json_schema", json_schema: { name: req.schemaName, schema: req.schema, strict: true } },
            document_annotation_prompt: req.prompt,
          }),
        });
      let res: Response;
      try {
        res = await send(req.pages);
        // La doc ne dit pas ce que fait l'API si des pages demandées n'existent pas (PDF d'une page) : si elle refuse
        // la demande, un seul nouvel essai avec la première page (à confirmer au premier essai réel, ADR-024).
        if ((res.status === 400 || res.status === 422) && req.pages.length > 1) res = await send([req.pages[0]!]);
      } catch {
        return { ok: false, reason: "INDISPONIBLE" };
      }
      if (res.status !== 200) return { ok: false, reason: "INDISPONIBLE" };
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        return { ok: false, reason: "REPONSE_INVALIDE" };
      }
      const b = body as { usage_info?: { pages_processed?: unknown }; document_annotation?: unknown };
      const pages = b.usage_info?.pages_processed;
      if (!isCount(pages)) return { ok: false, reason: "REPONSE_INVALIDE" };
      if (typeof b.document_annotation !== "string") return { ok: false, reason: "REPONSE_INVALIDE", pages };
      try {
        return { ok: true, json: JSON.parse(b.document_annotation), pages };
      } catch {
        return { ok: false, reason: "REPONSE_INVALIDE", pages };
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
