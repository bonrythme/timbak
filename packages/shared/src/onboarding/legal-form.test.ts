import { describe, expect, it } from "vitest";
import { LEGAL_FORMS, legalFormLabel } from "./legal-form.js";

describe("forme juridique", () => {
  it("donne un libellé en clair", () => {
    expect(legalFormLabel("5499")).toBe("SARL");
    expect(legalFormLabel("1000")).toBe("Entrepreneur individuel");
  });
  it("code inconnu : « Autre forme »", () => {
    expect(legalFormLabel("9999")).toBe("Autre forme");
  });
  it("la liste fermée a des codes de 4 chiffres uniques", () => {
    const codes = LEGAL_FORMS.map((f) => f.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of codes) expect(c).toMatch(/^\d{4}$/);
  });
});
