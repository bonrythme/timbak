import { describe, expect, it } from "vitest";
import { findThreshold, THRESHOLDS } from "../micro/thresholds-data.js";
import { applicableRates, findRate } from "./find-rate.js";
import type { ActivityType, Period, TaxKind, Territory } from "./schemas.js";
import { TAX_RATES_2026 } from "./seed-2026.js";

/*
 * Revérification avant le 1er janvier 2027 (ADR-020), faite le 16/12/2026.
 * Sources consultées :
 * - impots.gouv.fr, « Quels sont les différents taux de TVA applicables dans les DOM ? » (modifiée le 13/10/2026) :
 *   8,5 / 2,1 / 1,05 % inchangés ; 1,75 % réservé aux petits agriculteurs à partir du 01/01/2027 (déjà semé).
 * - Projet de loi de finances et projet de loi de financement de la sécurité sociale pour 2027 (pas encore promulgués
 *   au 16/12/2026) : aucun changement des taux de TVA courants, des cotisations des micro-entrepreneurs, du
 *   versement libératoire, de la formation professionnelle, des seuils de franchise ni des plafonds.
 * - Seuils de franchise de TVA : loi n° 2025-1044 du 3 novembre 2025, repris à l'article L. 233-9 du CIBS au 01/01/2027.
 * À revérifier une fois les deux lois publiées au Journal officiel.
 * Ce test fige ce que l'application servira le 1er janvier 2027 : si une ligne datée de 2027 est ajoutée, il échoue
 * et oblige à le mettre à jour en connaissance de cause.
 */
const D = "2027-01-01";
const at = (tax: TaxKind, territory: Territory, activityType: ActivityType, period: Period) =>
  findRate(TAX_RATES_2026, { tax, territory, activityType, period, date: D })?.rateBp ?? null;

describe("taux servis le 1er janvier 2027 (revérifiés le 16/12/2026)", () => {
  it("TVA métropole inchangée", () => {
    expect((["NORMAL", "INTERMEDIAIRE", "REDUIT", "PARTICULIER"] as const).map((a) => at("TVA", "FR_METRO", a, "ALL"))).toEqual([2000, 1000, 550, 210]);
  });
  it("TVA La Réunion : 1,75 % ne s'applique plus, le reste inchangé", () => {
    expect((["NORMAL", "PARTICULIER", "DOM_1_75", "DOM_1_05"] as const).map((a) => at("TVA", "REUNION", a, "ALL"))).toEqual([850, 210, null, 105]);
    expect(applicableRates(TAX_RATES_2026, "REUNION", D).some((r) => r.activityType === "DOM_1_75")).toBe(false);
  });
  it("cotisations, formation professionnelle et versement libératoire inchangés", () => {
    const acts = ["VENTE", "SERVICES_BIC", "LIBERAL_BNC", "LIBERAL_CIPAV"] as const;
    expect(acts.map((a) => at("URSSAF_MICRO", "FR_METRO", a, "ALL"))).toEqual([1230, 2120, 2560, 2320]);
    expect(acts.map((a) => (["DOM_P1", "DOM_P2", "DOM_P3"] as const).map((p) => at("URSSAF_MICRO", "REUNION", a, p)))).toEqual([
      [210, 620, 820],
      [360, 1060, 1420],
      [430, 1280, 1710],
      [780, 1160, 1550],
    ]);
    for (const t of ["FR_METRO", "REUNION"] as const) {
      expect((["ARTISAN", "COMMERCANT", "LIBERAL"] as const).map((a) => at("CFP_MICRO", t, a, "ALL"))).toEqual([30, 10, 20]);
      expect(acts.map((a) => at("VL_MICRO", t, a, "ALL"))).toEqual([100, 170, 220, 220]);
    }
  });
  it("aucune ligne datée de 2027 n'a encore été ajoutée, sauf la fin du 1,75 %", () => {
    expect(TAX_RATES_2026.filter((r) => r.effectiveFrom >= "2027-01-01").map((r) => `${r.tax}/${r.territory}/${r.activityType}`)).toEqual(["TVA/REUNION/DOM_1_75"]);
    expect(THRESHOLDS.filter((t) => t.effectiveFrom >= "2027-01-01")).toEqual([]);
  });
  it("seuils de franchise et plafonds inchangés", () => {
    const s = (kind: "TVA_FRANCHISE_BASE" | "TVA_FRANCHISE_MAJORE" | "MICRO_PLAFOND", activity: "VENTE" | "SERVICES") =>
      findThreshold(THRESHOLDS, { kind, territory: "REUNION", activity, date: D })?.amountCents;
    expect([s("TVA_FRANCHISE_BASE", "VENTE"), s("TVA_FRANCHISE_MAJORE", "VENTE"), s("TVA_FRANCHISE_BASE", "SERVICES"), s("TVA_FRANCHISE_MAJORE", "SERVICES")]).toEqual([8_500_000, 9_350_000, 3_750_000, 4_125_000]);
    expect([s("MICRO_PLAFOND", "VENTE"), s("MICRO_PLAFOND", "SERVICES")]).toEqual([20_310_000, 8_360_000]);
  });
});
