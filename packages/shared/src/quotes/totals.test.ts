import { describe, expect, it } from "vitest";
import { depositCents, lineTotalCents, quoteTotals } from "./totals.js";

describe("lineTotalCents", () => {
  it("quantité entière × prix", () => expect(lineTotalCents(2_000, 18_900)).toBe(37_800));
  it("quantité décimale, demi-centime arrondi vers le haut", () => {
    // 2,5 × 0,01 € = 0,025 € → 0,03 €
    expect(lineTotalCents(2_500, 1)).toBe(3);
    // 1,333 × 10,00 € = 13,33 €
    expect(lineTotalCents(1_333, 1_000)).toBe(1_333);
    // 0,001 × 0,01 € → 0
    expect(lineTotalCents(1, 1)).toBe(0);
    // 0,5 × 0,01 € = 0,005 → 0,01
    expect(lineTotalCents(500, 1)).toBe(1);
  });
  it("grands nombres sans perte de précision", () => {
    expect(lineTotalCents(1_000_000_000, 100_000_000)).toBe(100_000_000_000_000);
  });
  it("refuse une entrée non entière ou négative", () => {
    expect(() => lineTotalCents(1.5, 100)).toThrow();
    expect(() => lineTotalCents(1_000, -1)).toThrow();
  });
});

describe("quoteTotals", () => {
  it("TVA arrondie sur la base par taux, pas ligne par ligne (ADR-006)", () => {
    // 3 lignes à 0,05 € HT et 20 % : par ligne 0,01 × 3 = 0,03 ; sur la base (0,15) : 0,03.
    // 3 lignes à 0,02 € HT et 20 % : par ligne 0,004→0 × 3 = 0 ; sur la base 0,06 → 0,012 → 0,01.
    const t = quoteTotals(
      [
        { qtyMilli: 1_000, unitPriceCents: 2, vatBp: 2000 },
        { qtyMilli: 1_000, unitPriceCents: 2, vatBp: 2000 },
        { qtyMilli: 1_000, unitPriceCents: 2, vatBp: 2000 },
      ],
      { chargesVat: true },
    );
    expect(t.byRate).toEqual([{ vatBp: 2000, baseCents: 6, vatCents: 1 }]);
    expect(t.totalVatCents).toBe(1);
    expect(t.totalTtcCents).toBe(7);
  });
  it("exemple de la conception : 513,00 € HT à 8,50 %", () => {
    const t = quoteTotals(
      [
        { qtyMilli: 2_000, unitPriceCents: 18_900, vatBp: 850 },
        { qtyMilli: 3_000, unitPriceCents: 4_500, vatBp: 850 },
      ],
      { chargesVat: true },
    );
    expect(t.lines).toEqual([37_800, 13_500]);
    expect(t.totalHtCents).toBe(51_300);
    expect(t.totalVatCents).toBe(4_361);
    expect(t.totalTtcCents).toBe(55_661);
  });
  it("plusieurs taux, triés du plus fort au plus faible", () => {
    const t = quoteTotals(
      [
        { qtyMilli: 1_000, unitPriceCents: 10_000, vatBp: 210 },
        { qtyMilli: 1_000, unitPriceCents: 10_000, vatBp: 850 },
        { qtyMilli: 2_000, unitPriceCents: 5_000, vatBp: 210 },
      ],
      { chargesVat: true },
    );
    expect(t.byRate).toEqual([
      { vatBp: 850, baseCents: 10_000, vatCents: 850 },
      { vatBp: 210, baseCents: 20_000, vatCents: 420 },
    ]);
    expect(t.totalTtcCents).toBe(31_270);
  });
  it("taux zéro gardé comme un taux à part", () => {
    const t = quoteTotals([{ qtyMilli: 1_000, unitPriceCents: 100, vatBp: 0 }], { chargesVat: true });
    expect(t.byRate).toEqual([{ vatBp: 0, baseCents: 100, vatCents: 0 }]);
  });
  it("entreprise sans TVA : aucune ligne de TVA, TTC = HT", () => {
    const t = quoteTotals([{ qtyMilli: 1_000, unitPriceCents: 10_000, vatBp: 2000 }], { chargesVat: false });
    expect(t.byRate).toEqual([]);
    expect(t.totalVatCents).toBe(0);
    expect(t.totalTtcCents).toBe(10_000);
  });
  it("devis vide : tout à zéro", () => {
    expect(quoteTotals([], { chargesVat: true })).toEqual({ lines: [], byRate: [], totalHtCents: 0, totalVatCents: 0, totalTtcCents: 0 });
  });
  it("refuse un total au-delà de la borne", () => {
    expect(() => quoteTotals([{ qtyMilli: 1_000_000_000, unitPriceCents: 100_000_000, vatBp: 2000 }], { chargesVat: true })).toThrow(/TOTAL_TROP_GRAND/);
  });
  it("refuse un taux hors bornes", () => {
    expect(() => quoteTotals([{ qtyMilli: 1_000, unitPriceCents: 1, vatBp: 10_001 }], { chargesVat: true })).toThrow();
  });
});

describe("depositCents", () => {
  it("30 % de 556,61 € = 166,98 € (166,983 arrondi)", () => expect(depositCents(55_661, 3000)).toBe(16_698));
  it("demi-centime vers le haut", () => expect(depositCents(5, 5000)).toBe(3));
  it("0 % et 100 %", () => {
    expect(depositCents(12_345, 0)).toBe(0);
    expect(depositCents(12_345, 10_000)).toBe(12_345);
  });
});
