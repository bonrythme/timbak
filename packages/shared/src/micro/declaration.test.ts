import { describe, expect, it } from "vitest";
import type { TaxRate } from "../tax-rates/schemas.js";
import { declarationFigures, declarationPeriod, firstDeclarationDelayApplies, type MicroSettings } from "./declaration.js";
import type { LedgerLine } from "./ledger.js";

const rate = (tax: TaxRate["tax"], territory: TaxRate["territory"], activityType: TaxRate["activityType"], rateBp: number, effectiveFrom = "2026-01-01", period: TaxRate["period"] = "ALL"): TaxRate => ({
  tax,
  territory,
  activityType,
  period,
  effectiveFrom,
  rateBp,
  label: "x",
  sourceUrl: "https://exemple.fr",
  verifiedOn: "2026-12-13",
});
const RATES: TaxRate[] = [
  rate("URSSAF_MICRO", "FR_METRO", "SERVICES_BIC", 2120),
  rate("URSSAF_MICRO", "FR_METRO", "SERVICES_BIC", 2200, "2027-01-01"),
  rate("URSSAF_MICRO", "FR_METRO", "VENTE", 1230),
  rate("CFP_MICRO", "FR_METRO", "ARTISAN", 30),
  rate("VL_MICRO", "FR_METRO", "SERVICES_BIC", 170),
  rate("VL_MICRO", "FR_METRO", "VENTE", 100),
  rate("URSSAF_MICRO", "REUNION", "SERVICES_BIC", 530, "2026-01-01", "DOM_P1"),
  rate("URSSAF_MICRO", "REUNION", "SERVICES_BIC", 1060, "2026-01-01", "DOM_P2"),
  rate("CFP_MICRO", "REUNION", "ARTISAN", 30),
];
const metro: MicroSettings = { territory: "FR_METRO", microActivity: "SERVICES_BIC", secondMicroActivity: null, cfpCategory: "ARTISAN", vlOption: false, activityStart: "2020-01-01", declarationPeriod: "TRIMESTRIELLE" };
const line = (date: string, BIEN: number, SERVICE: number): LedgerLine => ({
  id: date + BIEN + SERVICE,
  source: "PAIEMENT",
  date,
  amountCents: BIEN + SERVICE,
  method: "VIREMENT",
  invoiceId: "f",
  nature: null,
  clientLabel: null,
  reference: null,
  baseCents: BIEN + SERVICE,
  byNature: { BIEN, SERVICE },
});

describe("période et échéance (confirmées par Nicolas)", () => {
  it("mensuelle : dernier jour du mois suivant", () => {
    expect(declarationPeriod("2026-01-15", "MENSUELLE")).toEqual({ start: "2026-01-01", end: "2026-01-31", dueOn: "2026-02-28" });
    expect(declarationPeriod("2026-12-03", "MENSUELLE")).toEqual({ start: "2026-12-01", end: "2026-12-31", dueOn: "2027-01-31" });
  });
  it("trimestrielle : 30 avril, 31 juillet, 31 octobre, 31 janvier", () => {
    expect(declarationPeriod("2026-02-10", "TRIMESTRIELLE")).toEqual({ start: "2026-01-01", end: "2026-03-31", dueOn: "2026-04-30" });
    expect(declarationPeriod("2026-05-10", "TRIMESTRIELLE").dueOn).toBe("2026-07-31");
    expect(declarationPeriod("2026-09-30", "TRIMESTRIELLE").dueOn).toBe("2026-10-31");
    expect(declarationPeriod("2026-12-31", "TRIMESTRIELLE")).toEqual({ start: "2026-10-01", end: "2026-12-31", dueOn: "2027-01-31" });
  });
  it("première année : délai minimum de 90 jours signalé", () => {
    expect(firstDeclarationDelayApplies("2026-11-15", { start: "2026-10-01", end: "2026-12-31" })).toBe(true);
    expect(firstDeclarationDelayApplies("2026-01-15", { start: "2026-10-01", end: "2026-12-31" })).toBe(false);
  });
});

describe("chiffre d'affaires et cotisations", () => {
  const q4 = { start: "2026-10-01", end: "2026-12-31" };
  it("une activité : tout le CA de la période, arrondi à l'euro à recopier, cotisation à l'euro", () => {
    const r = declarationFigures([line("2026-10-05", 0, 100_050), line("2026-12-31", 0, 20_000), line("2027-01-01", 0, 999_999)], metro, RATES, q4);
    if ("error" in r) throw new Error(r.error);
    expect(r.caByActivity).toEqual([{ activity: "SERVICES_BIC", exactCents: 120_050, roundedEuros: 1201 }]);
    expect(r.contributions).toEqual([
      { kind: "URSSAF_MICRO", activity: "SERVICES_BIC", rateBp: 2120, baseCents: 120_050, amountCents: 25_451, roundedEuros: 255 },
      { kind: "CFP_MICRO", activity: "ARTISAN", rateBp: 30, baseCents: 120_050, amountCents: 360, roundedEuros: 4 },
    ]);
    expect(r.totalCents).toBe(25_811);
    expect(r.totalEuros).toBe(259);
  });
  it("activité mixte : ventes et prestations séparées, versement libératoire si choisi", () => {
    const r = declarationFigures([line("2026-11-02", 30_000, 70_000)], { ...metro, microActivity: "VENTE", secondMicroActivity: "SERVICES_BIC", vlOption: true }, RATES, q4);
    if ("error" in r) throw new Error(r.error);
    expect(r.caByActivity).toEqual([
      { activity: "VENTE", exactCents: 30_000, roundedEuros: 300 },
      { activity: "SERVICES_BIC", exactCents: 70_000, roundedEuros: 700 },
    ]);
    expect(r.contributions.map((c) => [c.kind, c.activity, c.amountCents])).toEqual([
      ["URSSAF_MICRO", "VENTE", 3690],
      ["URSSAF_MICRO", "SERVICES_BIC", 14_840],
      ["CFP_MICRO", "ARTISAN", 300],
      ["VL_MICRO", "VENTE", 300],
      ["VL_MICRO", "SERVICES_BIC", 1190],
    ]);
  });
  it("une seule activité : la nature des lignes ne compte pas", () => {
    const r = declarationFigures([line("2026-11-02", 30_000, 70_000)], metro, RATES, q4);
    if ("error" in r) throw new Error(r.error);
    expect(r.caByActivity).toEqual([{ activity: "SERVICES_BIC", exactCents: 100_000, roundedEuros: 1000 }]);
  });
  it("changement de taux pendant la période : chaque encaissement au taux de sa date, arrondi sur la somme", () => {
    const r = declarationFigures([line("2026-12-30", 0, 333), line("2026-12-31", 0, 333), line("2027-01-02", 0, 10_000)], { ...metro, declarationPeriod: "MENSUELLE" }, RATES, { start: "2026-12-01", end: "2027-01-31" });
    if ("error" in r) throw new Error(r.error);
    expect(r.contributions.filter((c) => c.kind === "URSSAF_MICRO")).toEqual([
      { kind: "URSSAF_MICRO", activity: "SERVICES_BIC", rateBp: 2120, baseCents: 666, amountCents: 141, roundedEuros: 1 },
      { kind: "URSSAF_MICRO", activity: "SERVICES_BIC", rateBp: 2200, baseCents: 10_000, amountCents: 2200, roundedEuros: 22 },
    ]);
  });
  it("outre-mer : période P1 puis P2 au milieu d'une déclaration", () => {
    const reunion: MicroSettings = { ...metro, territory: "REUNION", activityStart: "2024-07-15" };
    // P1 jusqu'au 30/06/2026 (fin du 7e trimestre suivant le T3 2024).
    const r = declarationFigures([line("2026-06-30", 0, 10_000), line("2026-07-01", 0, 10_000)], reunion, RATES, { start: "2026-04-01", end: "2026-09-30" });
    if ("error" in r) throw new Error(r.error);
    expect(r.contributions.filter((c) => c.kind === "URSSAF_MICRO").map((c) => [c.rateBp, c.amountCents])).toEqual([
      [530, 530],
      [1060, 1060],
    ]);
  });
  it("taux manquant : erreur, jamais zéro", () => {
    expect(declarationFigures([line("2026-11-02", 0, 100)], { ...metro, territory: "GUADELOUPE" }, RATES, q4)).toMatchObject({ error: "TAUX_MANQUANT" });
  });
  it("remboursements supérieurs aux encaissements : CA à 0, jamais négatif", () => {
    const r = declarationFigures([line("2026-11-02", 0, -500)], metro, RATES, q4);
    if ("error" in r) throw new Error(r.error);
    expect(r.caByActivity[0]).toMatchObject({ exactCents: 0, roundedEuros: 0 });
    expect(r.totalCents).toBe(0);
  });
});

describe("outre-mer sans date de début d'activité", () => {
  it("erreur plutôt qu'une période devinée", () => {
    const r = declarationFigures([line("2026-11-02", 0, 100)], { ...metro, territory: "REUNION", activityStart: null }, RATES, { start: "2026-10-01", end: "2026-12-31" });
    expect(r).toMatchObject({ error: "TAUX_MANQUANT" });
  });
});
