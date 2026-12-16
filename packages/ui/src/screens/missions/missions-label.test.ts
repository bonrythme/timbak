import { describe, expect, it } from "vitest";
import { missionStatusLabel, missionTexts, reportCountLabel, scheduledLabel } from "./missions-label.js";

const FORBIDDEN = /\b(OCR|Factur-X|DSP2|BIC|RLS|EBE|BFR|SIG|LLM|prompt|token|webhook|FIELD|ADMIN|mission_id)\b/i;

describe("libellés des missions au métier", () => {
  it("chantier, intervention, commande, dossier ; « Mission » en repli ; accord du genre", () => {
    expect(missionTexts("CHANTIER")).toMatchObject({ list: "Mes chantiers", create: "Nouveau chantier", fromQuote: "Créer le chantier", none: "Aucun chantier en cours.", closedNotice: "Ce chantier n'est plus ouvert." });
    expect(["CHANTIER", "INTERVENTION", "COMMANDE", "DOSSIER", null].map((p) => missionTexts(p as never).ofThe)).toEqual(["du chantier", "de l'intervention", "de la commande", "du dossier", "de la mission"]);
    expect(missionTexts("INTERVENTION")).toMatchObject({ list: "Mes interventions", create: "Nouvelle intervention", fromQuote: "Créer l'intervention", closedNotice: "Cette intervention n'est plus ouverte." });
    expect(missionTexts("COMMANDE").create).toBe("Nouvelle commande");
    expect(missionTexts("DOSSIER").fromQuote).toBe("Créer le dossier");
    expect(missionTexts(null)).toMatchObject({ list: "Mes missions", create: "Nouvelle mission", noneForWorker: "Aucune mission pour vous en ce moment." });
    expect(missionTexts("CHANTIER").noneForWorker).toBe("Aucun chantier pour vous en ce moment.");
  });

  it("statuts accordés, vert pour terminé, ambre pour commencé, jamais de rouge", () => {
    expect(missionStatusLabel("COMMENCEE", "CHANTIER")).toEqual({ text: "Commencé", tone: "pending" });
    expect(missionStatusLabel("COMMENCEE", "INTERVENTION")).toEqual({ text: "Commencée", tone: "pending" });
    expect(missionStatusLabel("TERMINEE", "DOSSIER")).toEqual({ text: "Terminé", tone: "ok" });
    expect(missionStatusLabel("A_FAIRE", null)).toEqual({ text: "À faire", tone: "neutral" });
    expect(missionStatusLabel("ANNULEE", "COMMANDE")).toEqual({ text: "Annulée", tone: "neutral" });
  });

  it("date prévue : une seule formule quand il n'y en a pas (T3.2)", () => {
    expect(scheduledLabel(null)).toBe("Sans date");
    expect(scheduledLabel("2026-12-15")).toMatch(/15/);
  });
  it("nombre d'envois sans pastille", () => {
    expect(reportCountLabel(0)).toBe("Aucun envoi");
    expect(reportCountLabel(1)).toBe("1 envoi");
    expect(reportCountLabel(12)).toBe("12 envois");
  });

  it("aucun mot interdit", () => {
    for (const p of ["CHANTIER", "INTERVENTION", "COMMANDE", "DOSSIER", null] as const) expect(JSON.stringify(missionTexts(p))).not.toMatch(FORBIDDEN);
  });
});
