import { spokenBy, suggestionCard, transcriptLine, type SuggestionDTO } from "@timbak/shared";
import { describe, expect, it } from "vitest";
import { cardButton, prefilledQuoteText, suggestionTag, undoLabel } from "./report-text.js";

// CLAUDE.md § 7, plus « transcription » (choix 8 de l'étape 2).
const FORBIDDEN = /\b(OCR|Factur-X|DSP2|BIC|RLS|EBE|BFR|SIG|bilan comptable|marge contributive|LLM|IA|prompt|token|transcription|transcrire|intention|routeur)\b/i;
const CODES = /\b(STATUT|PREUVE|RESSOURCE|OPPORTUNITE|C_EST_NOTE|MARQUER_\w+)\b/;

const base: SuggestionDTO = { id: "00000000-0000-4000-8000-000000000001", intent: "STATUT", summary: "Chantier terminé, tout est propre.", statusHint: "TERMINEE", incident: false, catalogItemId: null, catalogItemLabel: null, state: "PROPOSEE" };

describe("textes du vocal et de la carte (fiche mission)", () => {
  it("bouton principal de la carte, accordé au métier", () => {
    expect(cardButton("MARQUER_TERMINEE", false)).toBe("Marquer terminé");
    expect(cardButton("MARQUER_TERMINEE", true)).toBe("Marquer terminée");
    expect(cardButton("MARQUER_COMMENCEE", false)).toBe("Marquer commencé");
    expect(cardButton("C_EST_NOTE", false)).toBe("C'est noté");
    expect(cardButton("VOIR_ARTICLE", false)).toBe("Voir l'article");
    expect(cardButton("PREPARER_DEVIS", false)).toBe("Préparer un devis");
  });

  it("étiquette « Preuve » seulement une fois notée", () => {
    expect(suggestionTag({ ...base, intent: "PREUVE", statusHint: null, state: "FAITE" })).toBe("Preuve");
    expect(suggestionTag({ ...base, intent: "PREUVE", statusHint: null, state: "PROPOSEE" })).toBeNull();
    expect(suggestionTag({ ...base, state: "FAITE" })).toBeNull();
  });

  it("dictée préremplie : résumé seul, ou « Pour {client} : … »", () => {
    expect(prefilledQuoteText("Devis pour la terrasse", null)).toBe("Devis pour la terrasse");
    expect(prefilledQuoteText("Devis pour la terrasse", "Mme Hoarau")).toBe("Pour Mme Hoarau : Devis pour la terrasse");
    expect(prefilledQuoteText("Devis pour la terrasse", "  ")).toBe("Devis pour la terrasse");
  });

  it("bandeau d'annulation du changement de statut", () => {
    expect(undoLabel("TERMINEE", false)).toBe("« Terminé » programmé");
    expect(undoLabel("COMMENCEE", true)).toBe("« Commencée » programmé");
  });

  it("aucun mot interdit dans les textes affichés", () => {
    const shown: string[] = [];
    for (const t of [
      { status: "EN_ATTENTE" as const, text: null, canRetry: false },
      { status: "FAITE" as const, text: "Le chantier est terminé.", canRetry: false },
      { status: "FAITE" as const, text: "  ", canRetry: false },
      { status: "ECHEC" as const, text: null, canRetry: true },
    ])
      for (const purged of [false, true]) {
        const l = transcriptLine(t, purged);
        if (l) shown.push(l.text, "note" in l && l.note ? l.note : "");
      }
    for (const intent of ["STATUT", "PREUVE", "RESSOURCE", "OPPORTUNITE"] as const)
      for (const incident of [false, true]) {
        const c = suggestionCard({ ...base, intent, incident, statusHint: intent === "STATUT" ? "TERMINEE" : null }, { status: "COMMENCEE" });
        shown.push(c.title, cardButton(c.primary, false), cardButton(c.primary, true));
      }
    shown.push(spokenBy("Karim Payet").heading, spokenBy("").heading, spokenBy("").source, undoLabel("TERMINEE", false), suggestionTag({ ...base, intent: "PREUVE", state: "FAITE" }) ?? "");
    for (const s of shown) {
      expect(s).not.toMatch(FORBIDDEN);
      expect(s).not.toMatch(CODES);
    }
  });
});
