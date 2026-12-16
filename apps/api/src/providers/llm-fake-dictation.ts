import { normalizeName } from "@timbak/shared";
import { FAKE_PIECE_SCHEMA, fakePieceVerdict } from "./fake-piece-verdict.js";
import { messageText, type Llm, type LlmRequest } from "./llm.js";
import { fakeRequestReading } from "./llm-fake-request.js";

/**
 * Développement et tests de bout en bout uniquement (`MISTRAL_MODE=fake`) : imite la dictée d'un devis sans aucun
 * appel extérieur. Repère les noms d'articles du catalogue (donné dans les consignes) dans le texte dicté, avec le
 * nombre qui les précède ; « chez X » donne le client. Rien de reconnu → une ligne libre avec le texte entendu.
 * « Analyser mon mois » (T2.6) : 3 constats qui recopient des valeurs reçues, sans rien calculer.
 * Rangement d'un vocal du terrain (T3.2 étape 2) : par mots-clés (« terminé », « commencé », « devis », « manque »,
 * « fuite », « photo »), sinon AUCUNE.
 */
const FIGURES = "Chiffres du mois (déjà calculés) :\n";

function fakeInsights(system: string) {
  const f = JSON.parse(system.slice(system.indexOf(FIGURES) + FIGURES.length).split("\n\n")[0]!) as { mois: string; ventesHt: string; encaisse: string; devis: { signes: number } };
  return {
    insights: [
      { title: "Vos ventes", observation: `Vous avez vendu ${f.ventesHt} en ${f.mois}.`, severity: "ok" },
      { title: "Votre encaissé", observation: `Vous avez encaissé ${f.encaisse} ce mois-ci.`, severity: "ok" },
      { title: "Vos devis", observation: `${f.devis.signes} devis signés ce mois-ci.`, severity: "attention", suggestedAction: "Relancez les devis en attente." },
    ],
  };
}
const CATALOG_LINE = /^([0-9a-f-]{36}) \| (.+) \| ([A-Z0-9_]+)$/gm;

function dictatedText(req: LlmRequest): string {
  const m = req.messages.find((x) => x.role === "user" && messageText(x).startsWith("<untrusted_data"));
  const raw = m ? messageText(m) : "";
  return raw.replace(/^<untrusted_data[^>]*>\n?/, "").replace(/\n?<\/untrusted_data>$/, "").trim();
}

const ROUTING = "Range-le dans une seule intention";
/** Même texte que `REQUEST_READING_MARK` (tasks.ts) : recopié pour ne pas lier le simulateur aux tâches. */
const REQUEST_READING_MARK = "Tu lis la demande d'un client";

function fakeRouting(text: string) {
  const t = normalizeName(text);
  const summary = text.slice(0, 200) || "Vocal";
  const base = { summary, statusHint: null, incident: false, catalogItemId: null };
  if (/devis/.test(t)) return { ...base, intent: "OPPORTUNITE" };
  if (/fuite|casse/.test(t)) return { ...base, intent: "RESSOURCE", incident: true };
  if (/manque/.test(t)) return { ...base, intent: "RESSOURCE" };
  if (/termine|fini/.test(t)) return { ...base, intent: "STATUT", statusHint: "TERMINEE" };
  if (/commence/.test(t)) return { ...base, intent: "STATUT", statusHint: "COMMENCEE" };
  if (/photo|preuve/.test(t)) return { ...base, intent: "PREUVE" };
  return { ...base, intent: "AUCUNE" };
}

export function createDictationFakeLlm(model = "mistral-small-latest"): Llm {
  return {
    model,
    async complete(req) {
      const sys = req.messages.find((x) => x.role === "system");
      const system = sys ? messageText(sys) : "";
      if (req.schemaName === FAKE_PIECE_SCHEMA) {
        const v = fakePieceVerdict(system);
        return v.ok ? { ...v, usage: { inputTokens: 900, outputTokens: 30 } } : v;
      }
      if (system.includes(FIGURES)) return { ok: true, json: { step: { kind: "final", final: fakeInsights(system) } }, usage: { inputTokens: 300, outputTokens: 60 } };
      const text = dictatedText(req);
      if (system.includes(REQUEST_READING_MARK)) return { ok: true, json: { step: { kind: "final", final: fakeRequestReading(system, text) } }, usage: { inputTokens: 400, outputTokens: 80 } };
      if (system.includes(ROUTING)) return { ok: true, json: { step: { kind: "final", final: fakeRouting(text) } }, usage: { inputTokens: 200, outputTokens: 30 } };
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
