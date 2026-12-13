import { describe, expect, it } from "vitest";
import { formatBasisPoints, formatIsoDate, parseEuros } from "./format.js";

describe("affichage", () => {
  it("taux en pourcentage à la française", () => {
    expect(formatBasisPoints(1230)).toBe("12,30 %");
    expect(formatBasisPoints(850)).toBe("8,50 %");
    expect(formatBasisPoints(2000)).toBe("20 %");
    expect(formatBasisPoints(105)).toBe("1,05 %");
    expect(formatBasisPoints(30)).toBe("0,30 %");
  });
  it("date JJ/MM/AAAA", () => {
    expect(formatIsoDate("2026-12-13")).toBe("13/12/2026");
  });
  it("saisie d'un prix en euros → centimes entiers, sans calcul à virgule", () => {
    expect(parseEuros("90")).toBe(9000);
    expect(parseEuros("90,5")).toBe(9050);
    expect(parseEuros(" 1 250,99 ")).toBe(125099);
    expect(parseEuros("12.30")).toBe(1230);
    expect(parseEuros("")).toBeNull();
    expect(parseEuros("12,345")).toBeNull();
    expect(parseEuros("-5")).toBeNull();
    expect(parseEuros("abc")).toBeNull();
  });
});
