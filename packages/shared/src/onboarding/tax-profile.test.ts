import { describe, expect, it } from "vitest";
import { TAX_RATES_2026 } from "../tax-rates/seed-2026.js";
import { sameRates, selectRates, storedTaxAnswersSchema, taxAnswersSchema, type TaxAnswers } from "./tax-profile.js";

const micro = (over: Partial<TaxAnswers> = {}): TaxAnswers => ({
  territory: "FR_METRO",
  isMicro: true,
  microActivity: "SERVICES_BIC",
  cfpCategory: "ARTISAN",
  vlOption: true,
  activityStart: "2025-05-01",
  chargesVat: "YES",
  declarationPeriod: "TRIMESTRIELLE",
  secondMicroActivity: null,
  ...over,
});
const company = (over: Partial<TaxAnswers> = {}): TaxAnswers => ({
  territory: "FR_METRO",
  isMicro: false,
  microActivity: null,
  cfpCategory: null,
  vlOption: null,
  activityStart: null,
  chargesVat: "YES",
  declarationPeriod: null,
  secondMicroActivity: null,
  ...over,
});
const seed = (tax: string, territory: string, activityType: string, period = "ALL") =>
  TAX_RATES_2026.find((r) => r.tax === tax && r.territory === territory && r.activityType === activityType && r.period === period && r.effectiveFrom === "2026-01-01")!.rateBp;

function ok(r: ReturnType<typeof selectRates>) {
  if (r.status !== "OK") throw new Error(`attendu OK, reçu ${r.reason}`);
  return r.rates;
}
const pick = (rates: ReturnType<typeof ok>, tax: string, a: string) => rates.find((r) => r.tax === tax && r.activityType === a);

describe("selectRates", () => {
  it("métropole, micro-entrepreneur artisan avec versement libératoire et TVA", () => {
    const rates = ok(selectRates(TAX_RATES_2026, micro(), "2026-12-13"));
    expect(pick(rates, "URSSAF_MICRO", "SERVICES_BIC")?.rateBp).toBe(seed("URSSAF_MICRO", "FR_METRO", "SERVICES_BIC"));
    expect(pick(rates, "VL_MICRO", "SERVICES_BIC")?.rateBp).toBe(seed("VL_MICRO", "FR_METRO", "SERVICES_BIC"));
    expect(pick(rates, "CFP_MICRO", "ARTISAN")?.rateBp).toBe(seed("CFP_MICRO", "FR_METRO", "ARTISAN"));
    expect(rates.filter((r) => r.tax === "TVA").map((r) => r.activityType).sort()).toEqual(["INTERMEDIAIRE", "NORMAL", "PARTICULIER", "REDUIT"]);
    expect(rates).toHaveLength(7);
    expect(rates.map((r) => r.tax)).toEqual(["URSSAF_MICRO", "CFP_MICRO", "VL_MICRO", "TVA", "TVA", "TVA", "TVA"]);
    expect(rates.filter((r) => r.tax === "TVA").map((r) => r.activityType)).toEqual(["NORMAL", "INTERMEDIAIRE", "REDUIT", "PARTICULIER"]);
    for (const r of rates) expect(r.verifiedOn).toBe("2026-12-13");
  });

  it("sans versement libératoire ni TVA : seulement cotisations et formation", () => {
    const rates = ok(selectRates(TAX_RATES_2026, micro({ vlOption: false, chargesVat: "NO" }), "2026-12-13"));
    expect(rates.map((r) => r.tax).sort()).toEqual(["CFP_MICRO", "URSSAF_MICRO"]);
  });

  it("La Réunion : la période dépend de l'ancienneté", () => {
    const at = (start: string) => {
      const rates = ok(selectRates(TAX_RATES_2026, micro({ territory: "REUNION", microActivity: "VENTE", activityStart: start, chargesVat: "NO" }), "2026-12-13"));
      const u = rates.find((r) => r.tax === "URSSAF_MICRO")!;
      return [u.period, u.rateBp];
    };
    expect(at("2026-03-01")).toEqual(["DOM_P1", seed("URSSAF_MICRO", "REUNION", "VENTE", "DOM_P1")]);
    expect(at("2024-01-15")).toEqual(["DOM_P2", seed("URSSAF_MICRO", "REUNION", "VENTE", "DOM_P2")]);
    expect(at("2020-01-01")).toEqual(["DOM_P3", seed("URSSAF_MICRO", "REUNION", "VENTE", "DOM_P3")]);
    expect(at("1987-06-01")).toEqual(["DOM_P3", seed("URSSAF_MICRO", "REUNION", "VENTE", "DOM_P3")]);
  });

  it("activité qui démarre plus tard : période calculée à son début", () => {
    const rates = ok(selectRates(TAX_RATES_2026, micro({ territory: "REUNION", activityStart: "2026-12-20", chargesVat: "NO" }), "2026-12-13"));
    expect(rates.find((r) => r.tax === "URSSAF_MICRO")?.period).toBe("DOM_P1");
  });

  it("cas où l'on ne peut pas confirmer", () => {
    expect(selectRates(TAX_RATES_2026, micro({ territory: "REUNION", activityStart: null }), "2026-12-13")).toEqual({ status: "CANNOT_CONFIRM", reason: "ACTIVITY_START_REQUIRED" });
    expect(selectRates(TAX_RATES_2026, micro({ territory: "GUYANE" }), "2026-12-13")).toEqual({ status: "CANNOT_CONFIRM", reason: "NO_RATES_FOR_TERRITORY" });
    expect(selectRates(TAX_RATES_2026, micro({ chargesVat: "UNKNOWN" }), "2026-12-13")).toEqual({ status: "CANNOT_CONFIRM", reason: "VAT_UNKNOWN" });
  });

  it("société sans TVA : rien à confirmer ; avec TVA à La Réunion en 2027 : plus de 1,75 %", () => {
    expect(selectRates(TAX_RATES_2026, company({ chargesVat: "NO" }), "2026-12-13")).toEqual({ status: "OK", rates: [] });
    const rates = ok(selectRates(TAX_RATES_2026, company({ territory: "REUNION" }), "2027-01-01"));
    expect(rates.some((r) => r.activityType === "DOM_1_75")).toBe(false);
    expect(rates.some((r) => r.activityType === "NORMAL")).toBe(true);
  });
});

describe("sameRates", () => {
  const rates = ok(selectRates(TAX_RATES_2026, micro(), "2026-12-13"));
  it("l'ordre ne compte pas", () => {
    expect(sameRates(rates, [...rates].reverse())).toBe(true);
  });
  it("un taux différent ou en moins : différent", () => {
    expect(sameRates(rates, rates.map((r, i) => (i === 0 ? { ...r, rateBp: r.rateBp + 1 } : r)))).toBe(false);
    expect(sameRates(rates, rates.slice(1))).toBe(false);
  });
});

describe("taxAnswersSchema", () => {
  it("un micro-entrepreneur doit dire son activité ; une société ne le doit pas", () => {
    expect(taxAnswersSchema.safeParse(micro({ microActivity: null })).success).toBe(false);
    expect(taxAnswersSchema.safeParse(company({ microActivity: "VENTE" })).success).toBe(false);
    expect(taxAnswersSchema.safeParse(micro()).success).toBe(true);
    expect(taxAnswersSchema.safeParse(micro({ activityStart: "1987-06-01" })).success).toBe(true);
    expect(taxAnswersSchema.safeParse(micro({ activityStart: "1899-12-31" })).success).toBe(false);
  });
});

describe("rythme de déclaration et 2e activité (T2.4)", () => {
  it("un micro-entrepreneur doit choisir son rythme ; une société n'en a pas", () => {
    expect(taxAnswersSchema.safeParse(micro({ declarationPeriod: null })).success).toBe(false);
    expect(taxAnswersSchema.safeParse(micro({ declarationPeriod: "MENSUELLE" })).success).toBe(true);
    expect(taxAnswersSchema.safeParse(company({ declarationPeriod: "MENSUELLE" })).success).toBe(false);
    expect(taxAnswersSchema.safeParse(company({ secondMicroActivity: "VENTE" })).success).toBe(false);
  });
  it("2e activité facultative : toujours la vente avec une activité de services ou libérale", () => {
    expect(taxAnswersSchema.safeParse(micro({ microActivity: "SERVICES_BIC", secondMicroActivity: "VENTE" })).success).toBe(true);
    expect(taxAnswersSchema.safeParse(micro({ microActivity: "VENTE", secondMicroActivity: "LIBERAL_BNC" })).success).toBe(true);
    expect(taxAnswersSchema.safeParse(micro({ microActivity: "VENTE", secondMicroActivity: "VENTE" })).success).toBe(false);
    expect(taxAnswersSchema.safeParse(micro({ microActivity: "SERVICES_BIC", secondMicroActivity: "LIBERAL_BNC" })).success).toBe(false);
  });
  it("une confirmation enregistrée avant T2.4 (sans rythme) se relit", () => {
    expect(storedTaxAnswersSchema.safeParse(micro({ declarationPeriod: null })).success).toBe(true);
    expect(storedTaxAnswersSchema.safeParse(micro({ microActivity: "VENTE", secondMicroActivity: "VENTE" })).success).toBe(false);
  });
  it("activité mixte : les taux confirmés listent les deux activités", () => {
    const rates = ok(selectRates(TAX_RATES_2026, micro({ microActivity: "SERVICES_BIC", secondMicroActivity: "VENTE", vlOption: true, chargesVat: "NO" }), "2026-12-13"));
    expect(rates.filter((r) => r.tax === "URSSAF_MICRO").map((r) => r.activityType)).toEqual(["SERVICES_BIC", "VENTE"]);
    expect(rates.filter((r) => r.tax === "VL_MICRO").map((r) => r.activityType)).toEqual(["SERVICES_BIC", "VENTE"]);
    expect(rates.filter((r) => r.tax === "CFP_MICRO")).toHaveLength(1);
  });
});
