import { describe, expect, it } from "vitest";
import { dictationResultSchema } from "./dictation-schemas.js";

const line = { catalogItemId: null, label: "Pose de carrelage", qty: "12", unit: "M2" };

describe("dictationResultSchema", () => {
  it("accepte une quantité décimale avec virgule", () => {
    expect(dictationResultSchema.safeParse({ lines: [{ ...line, qty: "2,5" }] }).success).toBe(true);
  });
  it("refuse une quantité négative ou un prix glissé dans la ligne", () => {
    expect(dictationResultSchema.safeParse({ lines: [{ ...line, qty: "-1" }] }).success).toBe(false);
    expect(dictationResultSchema.safeParse({ lines: [{ ...line, unitPriceCents: 100 }] }).success).toBe(false);
  });
  it("refuse plus de 50 lignes", () => {
    expect(dictationResultSchema.safeParse({ lines: Array.from({ length: 51 }, () => line) }).success).toBe(false);
  });
});
