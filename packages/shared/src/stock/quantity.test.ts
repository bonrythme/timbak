import { describe, expect, it } from "vitest";
import { formatQuantity, parseQuantity } from "./quantity.js";

describe("parseQuantity", () => {
  it("lit un entier, une virgule ou un point, avec espaces", () => {
    expect(parseQuantity("12", "M2")).toBe(12_000);
    expect(parseQuantity("12,5", "M2")).toBe(12_500);
    expect(parseQuantity("12.5", "LITRE")).toBe(12_500);
    expect(parseQuantity("1 000", "KG")).toBe(1_000_000);
    expect(parseQuantity("0,001", "KG")).toBe(1);
    expect(parseQuantity(" 12,50 ", "METRE")).toBe(12_500);
  });
  it("refuse plus de 3 décimales, un texte vide ou un signe", () => {
    expect(parseQuantity("1,0001", "KG")).toEqual({ error: "QUANTITE_INVALIDE" });
    expect(parseQuantity("", "KG")).toEqual({ error: "QUANTITE_INVALIDE" });
    expect(parseQuantity("-3", "KG")).toEqual({ error: "QUANTITE_INVALIDE" });
    expect(parseQuantity("abc", "KG")).toEqual({ error: "QUANTITE_INVALIDE" });
    expect(parseQuantity("1e3", "KG")).toEqual({ error: "QUANTITE_INVALIDE" });
  });
  it("refuse les décimales sur une unité entière (pièce, forfait)", () => {
    expect(parseQuantity("1,5", "PIECE")).toEqual({ error: "UNITE_ENTIERE" });
    expect(parseQuantity("2,0", "FORFAIT")).toBe(2_000);
    expect(parseQuantity("3", "PIECE")).toBe(3_000);
  });
  it("refuse au-delà de la borne", () => {
    expect(parseQuantity("1000001", "KG")).toEqual({ error: "QUANTITE_INVALIDE" });
    expect(parseQuantity("1000000", "KG")).toBe(1_000_000_000);
  });
});

describe("formatQuantity", () => {
  it("écrit la quantité avec l'unité, au singulier ou au pluriel", () => {
    expect(formatQuantity(1_000, "PIECE")).toBe("1 pièce");
    expect(formatQuantity(12_000, "PIECE")).toBe("12 pièces");
    expect(formatQuantity(12_500, "M2")).toBe("12,5 m²");
    expect(formatQuantity(1, "KG")).toBe("0,001 kg");
    expect(formatQuantity(0, "LITRE")).toBe("0 litre");
    expect(formatQuantity(1_500, "HEURE")).toBe("1,5 heure");
    expect(formatQuantity(2_000, "HEURE")).toBe("2 heures");
    expect(formatQuantity(-2_000, "PIECE")).toBe("-2 pièces");
    expect(formatQuantity(1_234_500, "METRE")).toBe("1 234,5 mètres");
  });
  it("fait l'aller-retour avec parseQuantity", () => {
    for (const t of ["0,001", "12,5", "1 000", "7"]) {
      const q = parseQuantity(t, "KG");
      expect(typeof q).toBe("number");
      expect(parseQuantity(formatQuantity(q as number, "KG").replace(/ kg$/, ""), "KG")).toBe(q);
    }
  });
});
