import { describe, expect, it } from "vitest";
import { formatCents, priceInput, stockLabel } from "./stock-label.js";

describe("stockLabel", () => {
  it("texte et ton selon l'état, jamais de rouge", () => {
    expect(stockLabel({ physicalMilli: 15_000, reservedMilli: 3_000, sellableMilli: 12_000, state: "DISPONIBLE" }, "PIECE")).toEqual({ text: "Disponible : 12 pièces", tone: "ok" });
    expect(stockLabel({ physicalMilli: 3_000, reservedMilli: 3_000, sellableMilli: 0, state: "EPUISE" }, "PIECE")).toEqual({ text: "Épuisé", tone: "neutral" });
    expect(stockLabel({ physicalMilli: 2_000, reservedMilli: 5_000, sellableMilli: -3_000, state: "A_COMMANDER", missingMilli: 3_000 }, "KG")).toEqual({ text: "À commander : 3 kg", tone: "pending" });
    expect(stockLabel({ physicalMilli: -1_000, reservedMilli: 0, sellableMilli: -1_000, state: "A_VERIFIER" }, "PIECE")).toEqual({ text: "Stock à vérifier", tone: "pending" });
  });
});

describe("montants", () => {
  it("centimes → « 189,00 € » et saisie « 14,90 »", () => {
    expect(formatCents(18_900)).toBe("189,00 €");
    expect(formatCents(123_456_78)).toBe("123 456,78 €");
    expect(formatCents(5)).toBe("0,05 €");
    expect(priceInput(1_490)).toBe("14,90");
    expect(priceInput(18_900)).toBe("189");
    expect(priceInput(null)).toBe("");
  });
});
