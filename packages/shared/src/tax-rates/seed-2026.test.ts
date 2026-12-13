import { describe, expect, it } from "vitest";
import { findRate } from "./find-rate.js";
import { taxRateSchema, type ActivityType, type Period, type TaxKind, type Territory } from "./schemas.js";
import { TAX_RATES_2026 } from "./seed-2026.js";

const at = (tax: TaxKind, territory: Territory, activityType: ActivityType, period: Period, date = "2026-12-13") =>
  findRate(TAX_RATES_2026, { tax, territory, activityType, period, date })?.rateBp ?? null;

describe("taux 2026 (validés par Nicolas le 13/12/2026)", () => {
  it("chaque ligne est valide et sourcée", () => {
    for (const r of TAX_RATES_2026) expect(taxRateSchema.parse(r)).toEqual(r);
  });
  it("aucune ligne en double", () => {
    const keys = TAX_RATES_2026.map((r) => [r.tax, r.territory, r.activityType, r.period, r.effectiveFrom].join("|"));
    expect(new Set(keys).size).toBe(keys.length);
  });
  it("seuls la métropole et La Réunion sont semés", () => {
    expect(new Set(TAX_RATES_2026.map((r) => r.territory))).toEqual(new Set(["FR_METRO", "REUNION"]));
  });
  it("TVA", () => {
    expect([at("TVA", "FR_METRO", "NORMAL", "ALL"), at("TVA", "FR_METRO", "INTERMEDIAIRE", "ALL"), at("TVA", "FR_METRO", "REDUIT", "ALL"), at("TVA", "FR_METRO", "PARTICULIER", "ALL")]).toEqual([2000, 1000, 550, 210]);
    expect([at("TVA", "REUNION", "NORMAL", "ALL"), at("TVA", "REUNION", "PARTICULIER", "ALL"), at("TVA", "REUNION", "DOM_1_75", "ALL"), at("TVA", "REUNION", "DOM_1_05", "ALL")]).toEqual([850, 210, 175, 105]);
    expect(at("TVA", "REUNION", "INTERMEDIAIRE", "ALL")).toBeNull();
    expect(at("TVA", "REUNION", "REDUIT", "ALL")).toBeNull();
    expect(at("TVA", "FR_METRO", "DOM_1_75", "ALL")).toBeNull();
  });
  it("le taux de 1,75 % prend fin le 01/01/2027", () => {
    expect(at("TVA", "REUNION", "DOM_1_75", "ALL", "2026-12-31")).toBe(175);
    expect(at("TVA", "REUNION", "DOM_1_75", "ALL", "2027-01-01")).toBeNull();
  });
  it("aucun taux connu avant 2026", () => {
    expect(at("TVA", "FR_METRO", "NORMAL", "ALL", "2025-12-31")).toBeNull();
  });
  it("cotisations URSSAF métropole", () => {
    expect((["VENTE", "SERVICES_BIC", "LIBERAL_BNC", "LIBERAL_CIPAV"] as const).map((a) => at("URSSAF_MICRO", "FR_METRO", a, "ALL"))).toEqual([1230, 2120, 2560, 2320]);
  });
  it("cotisations URSSAF Réunion par période", () => {
    const grid = (["VENTE", "SERVICES_BIC", "LIBERAL_BNC", "LIBERAL_CIPAV"] as const).map((a) =>
      (["DOM_P1", "DOM_P2", "DOM_P3"] as const).map((p) => at("URSSAF_MICRO", "REUNION", a, p)),
    );
    expect(grid).toEqual([
      [210, 620, 820],
      [360, 1060, 1420],
      [430, 1280, 1710],
      [780, 1160, 1550],
    ]);
    expect(at("URSSAF_MICRO", "REUNION", "VENTE", "ALL")).toBeNull();
  });
  it("formation professionnelle et versement libératoire, les deux territoires", () => {
    for (const t of ["FR_METRO", "REUNION"] as const) {
      expect([at("CFP_MICRO", t, "ARTISAN", "ALL"), at("CFP_MICRO", t, "COMMERCANT", "ALL"), at("CFP_MICRO", t, "LIBERAL", "ALL")]).toEqual([30, 10, 20]);
      expect((["VENTE", "SERVICES_BIC", "LIBERAL_BNC", "LIBERAL_CIPAV"] as const).map((a) => at("VL_MICRO", t, a, "ALL"))).toEqual([100, 170, 220, 220]);
    }
  });
  it("seules les cotisations URSSAF de La Réunion utilisent les périodes", () => {
    for (const r of TAX_RATES_2026) {
      const dom = r.tax === "URSSAF_MICRO" && r.territory === "REUNION";
      expect({ key: `${r.tax}/${r.territory}/${r.activityType}`, dom: r.period !== "ALL" }).toEqual({ key: `${r.tax}/${r.territory}/${r.activityType}`, dom });
    }
  });
  it("chaque code d'activité correspond à son impôt", () => {
    const allowed: Record<TaxKind, string[]> = {
      TVA: ["NORMAL", "INTERMEDIAIRE", "REDUIT", "PARTICULIER", "DOM_1_75", "DOM_1_05"],
      URSSAF_MICRO: ["VENTE", "SERVICES_BIC", "LIBERAL_BNC", "LIBERAL_CIPAV"],
      VL_MICRO: ["VENTE", "SERVICES_BIC", "LIBERAL_BNC", "LIBERAL_CIPAV"],
      CFP_MICRO: ["ARTISAN", "COMMERCANT", "LIBERAL"],
    };
    for (const r of TAX_RATES_2026) expect(allowed[r.tax]).toContain(r.activityType);
  });
});
