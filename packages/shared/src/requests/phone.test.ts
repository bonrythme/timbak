import { describe, expect, it } from "vitest";
import { normalizePhone } from "./phone.js";

describe("normalizePhone (client reconnu au même numéro)", () => {
  it("formes françaises et d'outre-mer → forme internationale", () => {
    for (const raw of ["06 12 34 56 78", "06.12.34.56.78", "+33 6 12 34 56 78", "0033612345678", "+33 (0)6 12 34 56 78"]) expect({ raw, n: normalizePhone(raw) }).toEqual({ raw, n: "+33612345678" });
    expect(normalizePhone("0692 12 34 56")).toBe("+262692123456");
    expect(normalizePhone("0262 21 00 00")).toBe("+262262210000");
    expect(normalizePhone("+262 692 12 34 56")).toBe("+262692123456");
    expect(normalizePhone("0690 12 34 56")).toBe("+590690123456");
    expect(normalizePhone("0696 12 34 56")).toBe("+596696123456");
    expect(normalizePhone("0694 12 34 56")).toBe("+594694123456");
  });
  it("illisible → null", () => {
    for (const raw of ["", "12", "abc", "06 12 34", "+33 6 12 34 56 78 90 12 34 56", "06-12-34-56-7x"]) expect({ raw, n: normalizePhone(raw) }).toEqual({ raw, n: null });
  });
});
