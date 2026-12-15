import { describe, expect, it } from "vitest";
import { FOLD_FROM, FOLD_TO, foldText, likePattern, parseSearchQuery } from "./search.js";

describe("recherche", () => {
  it("les deux tables d'accents ont exactement la même longueur (remplacements 1 pour 1)", () => {
    expect([...FOLD_FROM].length).toBe([...FOLD_TO].length);
    expect(FOLD_FROM.length).toBe(FOLD_TO.length);
    expect(new Set([...FOLD_FROM]).size).toBe([...FOLD_FROM].length);
  });
  it("minuscules sans accents", () => {
    expect(foldText("Hélène ÇA Œuvre")).toBe("helene ca Œuvre");
    expect(foldText("ÉLODIE Müller")).toBe("elodie muller");
  });
  it("montants reconnus", () => {
    expect(parseSearchQuery("450")?.amountCents).toBe(45000);
    expect(parseSearchQuery("450,00")?.amountCents).toBe(45000);
    expect(parseSearchQuery("450,5")?.amountCents).toBe(45050);
    expect(parseSearchQuery("450.5")?.amountCents).toBe(45050);
    expect(parseSearchQuery("450 €")?.amountCents).toBe(45000);
    expect(parseSearchQuery("1 200,50")?.amountCents).toBe(120050);
  });
  it("jamais de montant deviné dans un numéro", () => {
    const q = parseSearchQuery("F-2026-12");
    expect(q?.amountCents).toBeNull();
    expect(q?.number).toBe("F-2026-12");
    expect(parseSearchQuery("2026-0012")?.amountCents).toBeNull();
    expect(parseSearchQuery("2026-0012")?.number).toBe("2026-0012");
    expect(parseSearchQuery("450,123")?.amountCents).toBeNull();
  });
  it("texte seul : ni numéro ni montant", () => {
    expect(parseSearchQuery("Hélène")).toEqual({ text: "helene", number: null, amountCents: null });
  });
  it("longueurs et caractères refusés", () => {
    expect(parseSearchQuery("a")).toBeNull();
    expect(parseSearchQuery("1")?.amountCents).toBe(100);
    expect(parseSearchQuery("   ")).toBeNull();
    expect(parseSearchQuery("x".repeat(81))).toBeNull();
    expect(parseSearchQuery("ab\u0000")).toBeNull();
  });
  it("motif LIKE : % _ et \\ pris comme du texte", () => {
    expect(likePattern("50%_a\\b")).toBe("%50\\%\\_a\\\\b%");
  });
});
