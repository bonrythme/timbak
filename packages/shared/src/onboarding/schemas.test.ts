import { describe, expect, it } from "vitest";
import { companyIdentitySchema, siretQuerySchema } from "./schemas.js";

const identity = {
  siret: "732 829 320 00074",
  legalName: "Plomberie <b>A&B</b>",
  addressLine1: "12 rue des Lilas",
  addressLine2: "",
  postalCode: "97400",
  city: "Saint-Denis",
  legalFormCode: "1000",
  nafCode: "43.22A",
  nafNomenclature: "NAFRev2",
  source: "SIRENE",
};

describe("schémas du parcours", () => {
  it("identité : SIRET normalisé, complément vide ramené à null, texte gardé tel quel", () => {
    const i = companyIdentitySchema.parse(identity);
    expect(i.siret).toBe("73282932000074");
    expect(i.addressLine2).toBeNull();
    expect(i.legalName).toBe("Plomberie <b>A&B</b>");
  });
  it("identité : raison sociale trop longue, SIRET faux, code sans nomenclature refusés", () => {
    expect(companyIdentitySchema.safeParse({ ...identity, legalName: "x".repeat(201) }).success).toBe(false);
    expect(companyIdentitySchema.safeParse({ ...identity, legalName: "A\u0000B" }).success).toBe(false);
    expect(companyIdentitySchema.safeParse({ ...identity, city: "Lyon\n" + "x" }).success).toBe(false);
    expect(companyIdentitySchema.safeParse({ ...identity, addressLine2: "BAT\u0001B" }).success).toBe(false);
    expect(companyIdentitySchema.safeParse({ ...identity, siret: "73282932000075" }).success).toBe(false);
    expect(companyIdentitySchema.safeParse({ ...identity, nafNomenclature: null }).success).toBe(false);
    expect(companyIdentitySchema.safeParse({ ...identity, siret: null, nafCode: null, nafNomenclature: null, source: "MANUAL" }).success).toBe(true);
  });
  it("recherche : SIRET invalide refusé", () => {
    expect(siretQuerySchema.safeParse({ siret: "123" }).success).toBe(false);
  });
});
