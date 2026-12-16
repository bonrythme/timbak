import { describe, expect, it } from "vitest";
import { DOC_TEXT, docStateLabel, importRefusalText, signErrorText, versionLabel } from "./documents-text.js";

const FORBIDDEN = /\b(OCR|Factur-X|XFA|DSP2|BIC|RLS|EBE|BFR|SIG|LLM|transcription|CropBox|MediaBox|SHA|empreinte|hash|PDF\/A|AcroForm|worker|CDN)\b/i;

describe("textes des documents à signer", () => {
  it("aucun mot technique interdit", () => {
    const all = [
      ...Object.values(DOC_TEXT),
      ...(["PAS_UN_PDF", "PDF_ILLISIBLE", "PDF_PROTEGE", "FORMULAIRE_DYNAMIQUE", "TROP_DE_PAGES", "TROP_GROS", "PLACE_PLEINE", "CLIENT_INTROUVABLE"] as const).map(importRefusalText),
      ...["DOCUMENT_CHANGE", "TROP_DE_VERSIONS", "PLACE_PLEINE", "SIGNATURE_MANQUANTE", "IDENTITE_MANQUANTE", "FICHIER_PURGE", "PAGE_INCONNUE", "AUTRE"].map(signErrorText),
      ...(["IMPORTE", "SIGNE", "ENVOYE"] as const).map(docStateLabel),
    ];
    for (const t of all) expect(t).not.toMatch(FORBIDDEN);
  });

  it("états en mots, sans rouge", () => {
    expect(docStateLabel("IMPORTE")).toBe("Importé");
    expect(docStateLabel("SIGNE")).toBe("Signé");
    expect(docStateLabel("ENVOYE")).toBe("Envoyé");
  });

  it("messages de refus simples (conception § 4.2)", () => {
    expect(importRefusalText("PDF_PROTEGE")).toBe("Ce PDF est protégé : demandez une version non protégée.");
    expect(importRefusalText("FORMULAIRE_DYNAMIQUE")).toBe("Ce formulaire ne peut pas être signé ici : enregistrez-le d'abord en PDF classique (Imprimer → PDF).");
    expect(importRefusalText("TROP_GROS")).toBe("Ce fichier dépasse 10 Mo.");
    expect(importRefusalText("TROP_DE_PAGES")).toBe("Ce document a plus de 50 pages.");
    expect(DOC_TEXT.priorSignature).toBe("Ce document porte déjà une signature électronique. La vôtre la rendra invérifiable : l'original reste intact et téléchargeable.");
  });

  it("historique : original, puis versions avec le nombre de blocs", () => {
    expect(versionLabel({ seq: 0, placementCount: 0, signedAt: null }, "Europe/Paris")).toBe("Original");
    expect(versionLabel({ seq: 2, placementCount: 1, signedAt: "2026-12-15T10:00:00Z" }, "Europe/Paris")).toBe("Version 2 · 1 bloc · 15/12/2026 à 11:00");
    expect(versionLabel({ seq: 2, placementCount: 1, signedAt: "2026-12-15T10:00:00Z" }, "Indian/Reunion")).toBe("Version 2 · 1 bloc · 15/12/2026 à 14:00");
    expect(versionLabel({ seq: 3, placementCount: 4, signedAt: "2026-12-15T10:00:00Z" }, "Europe/Paris")).toMatch(/· 4 blocs ·/);
  });
});
