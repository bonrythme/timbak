import { describe, expect, it } from "vitest";
import { classifyInputSchema, entryInputSchema, expenseRegisterDtoSchema, linkInputSchema } from "./dto.js";

const U = "00000000-0000-4000-8000-000000000001";

describe("schémas des frais", () => {
  it("classement : champs en trop refusés, taux et montants entiers, motif seulement pour « pas un frais »", () => {
    const ok = { category: "VEHICULE", notReason: null, vat: { mode: "TAUX", rateBp: 2000 }, amounts: null, suggestedBy: "AUCUN" };
    expect(classifyInputSchema.safeParse(ok).success).toBe(true);
    expect(classifyInputSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(classifyInputSchema.safeParse({ ...ok, vat: { mode: "TAUX", rateBp: 19.6 } }).success).toBe(false);
    expect(classifyInputSchema.safeParse({ ...ok, vat: { mode: "TAUX" } }).success).toBe(false);
    expect(classifyInputSchema.safeParse({ ...ok, vat: { mode: "MONTANT", cents: -1 } }).success).toBe(false);
    expect(classifyInputSchema.safeParse({ ...ok, notReason: "AUTRE" }).success).toBe(false);
    expect(classifyInputSchema.safeParse({ ...ok, category: "PAS_UN_FRAIS", notReason: null }).success).toBe(false);
    expect(classifyInputSchema.safeParse({ ...ok, category: "PAS_UN_FRAIS", notReason: "VIREMENT_INTERNE", vat: null }).success).toBe(true);
    expect(classifyInputSchema.safeParse({ ...ok, amounts: { ttcCents: 1000, htCents: 1200 } }).success).toBe(false);
  });
  it("saisie : montant positif, fournisseur obligatoire, sans montants saisis de facture", () => {
    const c = { category: "VEHICULE", notReason: null, vat: { mode: "INCONNUE" }, amounts: null, suggestedBy: "AUCUN" };
    const e = { spentOn: "2026-12-04", supplier: "Station Total", label: null, amountTtcCents: 6240, classification: c };
    expect(entryInputSchema.safeParse(e).success).toBe(true);
    expect(entryInputSchema.safeParse({ ...e, amountTtcCents: 0 }).success).toBe(false);
    expect(entryInputSchema.safeParse({ ...e, supplier: " " }).success).toBe(false);
    expect(entryInputSchema.safeParse({ ...e, classification: { ...c, vat: { mode: "FACTURE" } } }).success).toBe(false);
    expect(entryInputSchema.safeParse({ ...e, classification: { ...c, amounts: { ttcCents: 1, htCents: null } } }).success).toBe(false);
  });
  it("lien : sortie et document identifiés", () => {
    expect(linkInputSchema.safeParse({ bankLineId: U, doc: { source: "RECUE", id: U } }).success).toBe(true);
    expect(linkInputSchema.safeParse({ bankLineId: U, doc: { source: "BANQUE", id: U } }).success).toBe(false);
  });
  it("registre vide valide", () => {
    expect(
      expenseRegisterDtoSchema.safeParse({
        period: { kind: "MOIS", start: "2026-12-01", end: "2026-12-31" },
        profile: { chargesVat: true, isMicro: false, vatRates: [2000] },
        rows: [],
        summary: { byCategory: [], directCents: 0, totalCents: 0, toClassify: { count: 0, cents: 0 }, vatUnknownCents: 0 },
      }).success,
    ).toBe(true);
  });
});
