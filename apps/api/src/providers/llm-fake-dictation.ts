import { normalizeName } from "@timbak/shared";
import type { Llm, LlmRequest } from "./llm.js";

/**
 * Développement et tests de bout en bout uniquement (`MISTRAL_MODE=fake`) : imite la dictée d'un devis sans aucun
 * appel extérieur. Repère les noms d'articles du catalogue (donné dans les consignes) dans le texte dicté, avec le
 * nombre qui les précède ; « chez X » donne le client. Rien de reconnu → une ligne libre avec le texte entendu.
 */
const CATALOG_LINE = /^([0-9a-f-]{36}) \| (.+) \| ([A-Z0-9_]+)$/gm;

function dictatedText(req: LlmRequest): string {
  const raw = req.messages.find((m) => m.role === "user" && m.content.startsWith("<untrusted_data"))?.content ?? "";
  return raw.replace(/^<untrusted_data[^>]*>\n?/, "").replace(/\n?<\/untrusted_data>$/, "").trim();
}

export function createDictationFakeLlm(model = "mistral-small-latest"): Llm {
  return {
    model,
    async complete(req) {
      const system = req.messages.find((m) => m.role === "system")?.content ?? "";
      const text = dictatedText(req);
      const norm = normalizeName(text);
      const lines: { catalogItemId: string | null; label: string; qty: string; unit: string }[] = [];
      for (const m of system.matchAll(CATALOG_LINE)) {
        const label = normalizeName(m[2]!);
        const at = norm.indexOf(label);
        if (at < 0) continue;
        const qty = /(?:^|\s)(\d+(?:[.,]\d{1,3})?)\s+(?:\S+\s+){0,2}$/.exec(norm.slice(0, at))?.[1] ?? "1";
        lines.push({ catalogItemId: m[1]!, label: m[2]!, qty, unit: m[3]! });
      }
      if (lines.length === 0 && text) lines.push({ catalogItemId: null, label: text.slice(0, 200), qty: "1", unit: "FORFAIT" });
      const client = /chez ([^,.\n]+)/i.exec(text)?.[1]?.trim();
      return { ok: true, json: { step: { kind: "final", final: { ...(client ? { clientName: client } : {}), lines } } }, usage: { inputTokens: 100, outputTokens: 20 } };
    },
  };
}
