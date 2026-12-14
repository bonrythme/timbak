import { describe, expect, it } from "vitest";
import { findThreshold, THRESHOLDS } from "./thresholds-data.js";

describe("seuils de référence (ADR-030)", () => {
  it("chaque ligne a une source https et une date de vérification", () => {
    for (const t of THRESHOLDS) {
      expect(t.sourceUrl).toMatch(/^https:\/\/[^/\s]+\.[^/\s]+/);
      expect(t.verifiedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(t.amountCents).toBeGreaterThan(0);
    }
  });
  it("valeurs confirmées par Nicolas le 14/12/2026", () => {
    const q = (kind: "TVA_FRANCHISE_BASE" | "TVA_FRANCHISE_MAJORE" | "MICRO_PLAFOND", activity: "VENTE" | "SERVICES", territory: "FR_METRO" | "REUNION" = "REUNION") =>
      findThreshold(THRESHOLDS, { kind, territory, activity, date: "2026-12-14" })?.amountCents;
    expect(q("TVA_FRANCHISE_BASE", "VENTE")).toBe(8_500_000);
    expect(q("TVA_FRANCHISE_MAJORE", "VENTE")).toBe(9_350_000);
    expect(q("TVA_FRANCHISE_BASE", "SERVICES", "FR_METRO")).toBe(3_750_000);
    expect(q("TVA_FRANCHISE_MAJORE", "SERVICES")).toBe(4_125_000);
    expect(q("MICRO_PLAFOND", "VENTE")).toBe(20_310_000);
    expect(q("MICRO_PLAFOND", "SERVICES", "FR_METRO")).toBe(8_360_000);
  });
  it("Guyane et Mayotte : aucun seuil de TVA (hors TVA), mais le plafond micro", () => {
    for (const territory of ["GUYANE", "MAYOTTE"] as const) {
      expect(findThreshold(THRESHOLDS, { kind: "TVA_FRANCHISE_BASE", territory, activity: "VENTE", date: "2026-12-14" })).toBeNull();
      expect(findThreshold(THRESHOLDS, { kind: "MICRO_PLAFOND", territory, activity: "VENTE", date: "2026-12-14" })?.amountCents).toBe(20_310_000);
    }
  });
  it("la ligne la plus récente non future ; rien avant la première date d'effet", () => {
    const rows = [
      { ...THRESHOLDS[0]!, effectiveFrom: "2026-01-01", amountCents: 1 },
      { ...THRESHOLDS[0]!, effectiveFrom: "2027-01-01", amountCents: 2 },
    ];
    const k = { kind: rows[0]!.kind, territory: rows[0]!.territory, activity: rows[0]!.activity };
    expect(findThreshold(rows, { ...k, date: "2026-12-31" })?.amountCents).toBe(1);
    expect(findThreshold(rows, { ...k, date: "2027-01-01" })?.amountCents).toBe(2);
    expect(findThreshold(rows, { ...k, date: "2025-12-31" })).toBeNull();
  });
});
