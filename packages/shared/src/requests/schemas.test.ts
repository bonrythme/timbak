import { describe, expect, it } from "vitest";
import { pasteRequestSchema, requestFormSchema, requestReadingSchema } from "./schemas.js";

const form = { name: "Mme Payet", phone: "0692 12 34 56", when: "ASAP", issuedAt: "x" };

describe("schémas des demandes", () => {
  it("formulaire public : téléphone ou email exigé ; email en minuscules ; piège vide par défaut", () => {
    expect(requestFormSchema.parse(form)).toMatchObject({ items: [], trap: "" });
    expect(requestFormSchema.safeParse({ ...form, phone: "" }).success).toBe(false);
    expect(requestFormSchema.parse({ ...form, phone: undefined, email: " Client@Exemple.FR " }).email).toBe("client@exemple.fr");
    expect(requestFormSchema.safeParse({ ...form, email: "pas-un-email" }).success).toBe(false);
    expect(requestFormSchema.safeParse({ ...form, name: "A\u0007" }).success).toBe(false);
    expect(requestFormSchema.safeParse({ ...form, extra: 1 }).success).toBe(false);
    expect(requestFormSchema.safeParse({ ...form, details: "x".repeat(2_001) }).success).toBe(false);
    expect(requestFormSchema.parse({ ...form, details: "ligne 1\r\nligne 2" }).details).toBe("ligne 1\nligne 2");
    expect(requestFormSchema.safeParse({ ...form, items: Array.from({ length: 31 }, () => ({ itemId: "00000000-0000-4000-8000-000000000001", qty: "1" })) }).success).toBe(false);
  });
  it("lecture de l'assistant : aucun champ de prix accepté", () => {
    const ok = { lines: [{ itemId: null, label: "Carrelage", qty: null }], wished: null, clear: false, question: "Quelle surface ?", contact: { name: null, email: null, phone: null, address: null } };
    expect(requestReadingSchema.safeParse(ok).success).toBe(true);
    expect(requestReadingSchema.safeParse({ ...ok, lines: [{ ...ok.lines[0], unitPriceCents: 0 }] }).success).toBe(false);
    expect(requestReadingSchema.safeParse({ ...ok, total: 0 }).success).toBe(false);
  });
  it("coller un email : 20 000 caractères au plus, non vide", () => {
    expect(pasteRequestSchema.safeParse({ text: "  " }).success).toBe(false);
    expect(pasteRequestSchema.safeParse({ text: "x".repeat(20_001) }).success).toBe(false);
    expect(pasteRequestSchema.parse({ text: " Bonjour " }).text).toBe("Bonjour");
  });
});
