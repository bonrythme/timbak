import { describe, expect, it } from "vitest";
import { applicableRates, findRate } from "./find-rate.js";
import type { TaxRate } from "./schemas.js";

const base = {
  tax: "TVA",
  territory: "REUNION",
  activityType: "NORMAL",
  period: "ALL",
  label: "TVA normale",
  sourceUrl: "https://www.impots.gouv.fr/",
  verifiedOn: "2026-12-13",
} as const;

const rates: TaxRate[] = [
  { ...base, effectiveFrom: "2027-01-01", rateBp: 900 },
  { ...base, effectiveFrom: "2026-01-01", rateBp: 850 },
  { ...base, effectiveFrom: "2028-01-01", rateBp: null },
  { ...base, territory: "FR_METRO", effectiveFrom: "2026-01-01", rateBp: 2000 },
  { ...base, activityType: "PARTICULIER", effectiveFrom: "2026-01-01", rateBp: 210 },
];

const q = (date: string, territory: "REUNION" | "FR_METRO" | "GUYANE" = "REUNION") =>
  findRate(rates, { tax: "TVA", territory, activityType: "NORMAL", period: "ALL", date })?.rateBp ?? null;

describe("findRate", () => {
  it("aucun taux avant la première date d'effet", () => expect(q("2025-12-31")).toBeNull());
  it("le taux s'applique dès sa date d'effet", () => expect(q("2026-01-01")).toBe(850));
  it("le taux reste valable jusqu'à la veille du suivant", () => expect(q("2026-12-31")).toBe(850));
  it("le nouveau taux s'applique le jour même de son entrée en vigueur", () => expect(q("2027-01-01")).toBe(900));
  it("une ligne de fin signifie « pas de taux »", () => expect(q("2028-06-01")).toBeNull());
  it("ne mélange pas les territoires", () => {
    expect(q("2026-06-01", "FR_METRO")).toBe(2000);
    expect(q("2026-06-01", "GUYANE")).toBeNull();
  });
  it("tient compte du type d'activité et de la période", () => {
    expect(findRate(rates, { tax: "TVA", territory: "REUNION", activityType: "PARTICULIER", period: "ALL", date: "2026-06-01" })?.rateBp).toBe(210);
    expect(findRate(rates, { tax: "TVA", territory: "REUNION", activityType: "NORMAL", period: "DOM_P1", date: "2026-06-01" })).toBeNull();
  });
  it("refuse une date mal formée", () => {
    expect(() => findRate(rates, { tax: "TVA", territory: "REUNION", activityType: "NORMAL", period: "ALL", date: "2026-02-30" })).toThrow();
  });
});

describe("applicableRates", () => {
  it("donne un taux par clé pour le territoire, sans les lignes de fin", () => {
    expect(applicableRates(rates, "REUNION", "2027-06-01").map((r) => [r.activityType, r.rateBp])).toEqual([
      ["NORMAL", 900],
      ["PARTICULIER", 210],
    ]);
    expect(applicableRates(rates, "REUNION", "2028-06-01").map((r) => r.activityType)).toEqual(["PARTICULIER"]);
    expect(applicableRates(rates, "FR_METRO", "2026-06-01").map((r) => r.rateBp)).toEqual([2000]);
    expect(applicableRates(rates, "REUNION", "2025-06-01")).toEqual([]);
  });
});
