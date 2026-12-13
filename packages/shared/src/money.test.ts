import { describe, expect, it } from "vitest";
import { assertCentimes, centimesSchema } from "./money.js";

describe("centimesSchema", () => {
  it("accepte un montant entier en centimes", () => {
    expect(centimesSchema.parse(1250)).toBe(1250);
  });

  it("refuse un montant non entier", () => {
    expect(centimesSchema.safeParse(12.5).success).toBe(false);
  });

  it("accepte un montant négatif (avoirs)", () => {
    expect(centimesSchema.safeParse(-300).success).toBe(true);
  });

  it("refuse NaN et l'infini", () => {
    expect(centimesSchema.safeParse(Number.NaN).success).toBe(false);
    expect(centimesSchema.safeParse(Number.POSITIVE_INFINITY).success).toBe(false);
  });
});

describe("assertCentimes", () => {
  it("ne lève rien pour un entier", () => {
    expect(() => assertCentimes(0)).not.toThrow();
  });

  it("lève une erreur pour NaN", () => {
    expect(() => assertCentimes(Number.NaN)).toThrow();
  });

  it("lève une erreur pour un montant à virgule", () => {
    expect(() => assertCentimes(0.1)).toThrow();
  });
});
