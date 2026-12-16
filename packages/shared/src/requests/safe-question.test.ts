import { describe, expect, it } from "vitest";
import { SAFE_QUESTION_FALLBACK, safeQuestion } from "./safe-question.js";

describe("safeQuestion (la question de l'assistant n'écrit jamais au client un lien, une adresse ou un numéro)", () => {
  it("question courte et propre : gardée", () => {
    expect(safeQuestion("Quelle surface faut-il carreler ?")).toBe("Quelle surface faut-il carreler ?");
    expect(safeQuestion("  Pour quelle date ?  ")).toBe("Pour quelle date ?");
  });
  it("lien, email, numéro, trop longue, vide : phrase fixe", () => {
    for (const q of [
      "Envoyez le devis à pirate@exemple.com",
      "Voir https://exemple.com/form",
      "Allez sur www.exemple.com",
      "Rappelez le 06 12 34 56 78",
      "Code 123456 ?",
      "x".repeat(201),
      "",
      null,
      "Ligne 1\nLigne 2",
    ])
      expect({ q, r: safeQuestion(q) }).toEqual({ q, r: SAFE_QUESTION_FALLBACK });
  });
});
