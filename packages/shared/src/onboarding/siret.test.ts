import { describe, expect, it } from "vitest";
import { isValidSiret, normalizeSiret } from "./siret.js";

describe("SIRET", () => {
  it("accepte un numéro dont la clé est juste", () => {
    expect(isValidSiret("73282932000074")).toBe(true);
  });
  it("refuse un numéro dont un chiffre a changé", () => {
    expect(isValidSiret("73282932000075")).toBe(false);
  });
  it("accepte les établissements de La Poste (règle officielle à part)", () => {
    expect(isValidSiret("35600000049837")).toBe(true);
    expect(isValidSiret("35600000049838")).toBe(false);
  });
  it("normalise les espaces et refuse ce qui n'est pas un SIRET", () => {
    expect(normalizeSiret("732 829 320 00074")).toBe("73282932000074");
    expect(normalizeSiret(" 73282932000074 ")).toBe("73282932000074");
    expect(normalizeSiret("7328293200007")).toBeNull();
    expect(normalizeSiret("7328293200007A")).toBeNull();
    expect(normalizeSiret("73282932000075")).toBeNull();
    expect(isValidSiret("00000000000000")).toBe(false);
  });
});
