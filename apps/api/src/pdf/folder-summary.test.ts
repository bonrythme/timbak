import { describe, expect, it } from "vitest";
import { folderSummaryPdf } from "./folder-summary.js";
import { pdfTexts } from "./pdf-text.test-helper.js";

/* T3.3 PR 2b, tâche 11 — récapitulatif PDF joint au ZIP d'un dossier. */
describe("récapitulatif du dossier", () => {
  it("titre, entreprise, client, une ligne par pièce (état, fichiers, date de dépôt locale, avis), effacement signalé", async () => {
    const pdf = await folderSummaryPdf({
      company: { legalName: "PLOMBERIE DU LAGON", siret: "99900000100019" },
      title: "Aide rénovation",
      clientName: "Mme Payet",
      territory: "REUNION",
      at: new Date("2026-12-15T21:30:00Z"),
      rows: [
        { label: "Avis d'imposition", status: "Acceptée", files: 1, lastReceivedAt: new Date("2026-12-14T21:30:00Z"), verdict: "Semble bon", erased: false },
        { label: "Photo du compteur 🧾", status: "À déposer", files: 0, lastReceivedAt: null, verdict: null, erased: true },
      ],
    });
    expect(Buffer.from(pdf).subarray(0, 5).toString()).toBe("%PDF-");
    const text = pdfTexts(pdf).join(" | ");
    expect(text).toContain("Dossier administratif — Aide rénovation");
    expect(text).toContain("PLOMBERIE DU LAGON");
    expect(text).toContain("SIRET 999 000 001 00019");
    expect(text).toContain("Client : Mme Payet");
    expect(text).toContain("Avis d'imposition");
    expect(text).toContain("Acceptée");
    // 14/12 21:30 UTC = 15/12 01:30 à La Réunion.
    expect(text).toContain("15/12/2026");
    expect(text).toContain("Semble bon");
    expect(text).toContain("Un fichier a été effacé par vous.");
    expect(text).toContain("Simple avis automatique : c'est vous qui décidez.");
    expect(text).not.toMatch(/\b(OCR|IA|LLM|conforme|jeton)\b/);
  });
});
