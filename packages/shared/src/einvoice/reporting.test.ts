import { describe, expect, it } from "vitest";
import {
  REPORTING_START,
  dailyPayments,
  dailyTransactions,
  paymentShares,
  recetteParts,
  reportScope,
  reportingFloor,
  reportingPeriods,
  splitByNature,
  territoryOfPostalCode,
} from "./reporting.js";

/* T2.4 étape 3c (ADR-034) : totaux par jour des ventes aux particuliers et de leurs encaissements. */

const MIXTE = splitByNature(
  [
    { vatBp: 2000, htCents: 30_000, vatCents: 6_000 },
    { vatBp: 1000, htCents: 50_000, vatCents: 5_000 },
  ],
  [
    { vatBp: 2000, nature: "BIEN", htCents: 30_000 },
    { vatBp: 1000, nature: "SERVICE", htCents: 50_000 },
  ],
);

describe("plancher", () => {
  it("max(01/09/2027, première activation) ; null si jamais activé", () => {
    expect(REPORTING_START).toBe("2027-09-01");
    expect(reportingFloor("2027-10-03")).toBe("2027-10-03");
    expect(reportingFloor("2026-12-14")).toBe("2027-09-01");
    expect(reportingFloor(null)).toBeNull();
  });
});

describe("territoire d'un code postal", () => {
  it("DOM, COM/TAAF, métropole, vide", () => {
    expect(territoryOfPostalCode("97400")).toBe("REUNION");
    expect(territoryOfPostalCode("97100")).toBe("GUADELOUPE");
    // Saint-Barthélemy et Saint-Martin : collectivités hors du champ de la TVA (art. 294 CGI), malgré le 971 (Nicolas, 14/12).
    expect(territoryOfPostalCode("97133")).toBe("HORS_TVA");
    expect(territoryOfPostalCode("97150")).toBe("HORS_TVA");
    expect(reportScope({ orgTerritory: "GUADELOUPE", clientKind: "PARTICULIER", clientCountry: "FR", clientPostalCode: "97133", platformRejected: false })).toBe("ETRANGER");
    expect(territoryOfPostalCode("97200")).toBe("MARTINIQUE");
    expect(territoryOfPostalCode("97300")).toBe("GUYANE");
    expect(territoryOfPostalCode("97600")).toBe("MAYOTTE");
    for (const cp of ["97500", "97700", "97800", "98400", "98600", "98700", "98800"]) expect(territoryOfPostalCode(cp)).toBe("HORS_TVA");
    expect(territoryOfPostalCode("75011")).toBe("FR_METRO");
    expect(territoryOfPostalCode(" 20000 ")).toBe("FR_METRO");
    expect(territoryOfPostalCode(null)).toBeNull();
    expect(territoryOfPostalCode("")).toBeNull();
    expect(territoryOfPostalCode("7501")).toBeNull();
  });
});

describe("qui est déclaré", () => {
  const base = { orgTerritory: "FR_METRO" as const, clientKind: "PARTICULIER" as const, clientCountry: "FR", clientPostalCode: "75011", platformRejected: false };
  it("particulier du même territoire : déclaré", () => expect(reportScope(base)).toBe("DECLAREE"));
  it("particulier en métropole d'une entreprise réunionnaise : à déclarer à part", () =>
    expect(reportScope({ ...base, orgTerritory: "REUNION" })).toBe("ETRANGER"));
  it("pays étranger, COM : à part", () => {
    expect(reportScope({ ...base, clientCountry: "BE" })).toBe("ETRANGER");
    expect(reportScope({ ...base, clientPostalCode: "98800" })).toBe("ETRANGER");
    expect(reportScope({ ...base, clientPostalCode: "97500" })).toBe("ETRANGER");
  });
  it("entreprise en Guyane ou à Mayotte : rien", () => {
    expect(reportScope({ ...base, orgTerritory: "GUYANE", clientPostalCode: "97300" })).toBe("AUCUNE");
    expect(reportScope({ ...base, orgTerritory: "MAYOTTE", clientPostalCode: "97600" })).toBe("AUCUNE");
  });
  it("pro, type vide, code postal manquant, rejet plateforme", () => {
    expect(reportScope({ ...base, clientKind: "PROFESSIONNEL" })).toBe("PROFESSIONNEL");
    expect(reportScope({ ...base, clientKind: null })).toBe("TYPE_A_PRECISER");
    expect(reportScope({ ...base, clientPostalCode: null })).toBe("CODE_POSTAL_A_COMPLETER");
    expect(reportScope({ ...base, platformRejected: true })).toBe("AUCUNE");
  });
});

describe("répartition par nature", () => {
  it("facture mixte 20 % fournitures + 10 % pose", () => {
    expect(MIXTE).toEqual([
      { category: "TLB1", vatBp: 2000, htCents: 30_000, vatCents: 6_000 },
      { category: "TPS1", vatBp: 1000, htCents: 50_000, vatCents: 5_000 },
    ]);
  });
  it("un même taux partagé : prorata des HT, plus fort reste, somme = totaux du taux", () => {
    const p = splitByNature(
      [{ vatBp: 2000, htCents: 10_000, vatCents: 2_001 }],
      [
        { vatBp: 2000, nature: "BIEN", htCents: 3_333 },
        { vatBp: 2000, nature: "SERVICE", htCents: 6_667 },
      ],
    );
    expect(p.reduce((s, x) => s + x.htCents, 0)).toBe(10_000);
    expect(p.reduce((s, x) => s + x.vatCents, 0)).toBe(2_001);
    expect(p.find((x) => x.category === "TPS1")!.vatCents).toBe(1_334);
  });
  it("ligne offerte à son propre taux (totaux à 0) : taux ignoré, rien ne lève (revue C2)", () => {
    const p = splitByNature(
      [
        { vatBp: 2000, htCents: 10_000, vatCents: 2_000 },
        { vatBp: 1000, htCents: 0, vatCents: 0 },
      ],
      [
        { vatBp: 2000, nature: "SERVICE", htCents: 10_000 },
        { vatBp: 1000, nature: "BIEN", htCents: 0 },
      ],
    );
    expect(p).toEqual([{ category: "TPS1", vatBp: 2000, htCents: 10_000, vatCents: 2_000 }]);
  });
  it("taux sans ligne positive mais totaux non nuls : réparti sur la valeur des lignes du taux (revue C2)", () => {
    const p = splitByNature([{ vatBp: 1000, htCents: -500, vatCents: -50 }], [{ vatBp: 1000, nature: "BIEN", htCents: -500 }]);
    expect(p).toEqual([{ category: "TLB1", vatBp: 1000, htCents: -500, vatCents: -50 }]);
  });
  it("solde après acomptes : lignes ramenées aux totaux nets du taux", () => {
    const p = splitByNature([{ vatBp: 1000, htCents: 30_000, vatCents: 3_000 }], [{ vatBp: 1000, nature: "SERVICE", htCents: 50_000 }]);
    expect(p).toEqual([{ category: "TPS1", vatBp: 1000, htCents: 30_000, vatCents: 3_000 }]);
  });
});

describe("encaissements", () => {
  it("500,00 sur la facture mixte (TTC 910,00) : part prestations 302,20", () => {
    expect(paymentShares(50_000, { kind: "FACTURE", parts: MIXTE })).toEqual([{ vatBp: 1000, amountCents: 30_220 }]);
  });
  it("acompte : toutes les parts ; somme = le paiement", () => {
    const s = paymentShares(50_000, { kind: "ACOMPTE", parts: MIXTE });
    expect(s.reduce((a, x) => a + x.amountCents, 0)).toBe(50_000);
    expect(s).toEqual([
      { vatBp: 2000, amountCents: 19_780 },
      { vatBp: 1000, amountCents: 30_220 },
    ]);
  });
  it("paiement annulé : part négative", () => {
    expect(paymentShares(-50_000, { kind: "FACTURE", parts: MIXTE })).toEqual([{ vatBp: 1000, amountCents: -30_220 }]);
  });
  it("biens seuls : rien", () => {
    expect(paymentShares(10_000, { kind: "FACTURE", parts: [MIXTE[0]!] })).toEqual([]);
  });
});

describe("recette sans facture", () => {
  it("120,00 à 20 % → 100,00 + 20,00 ; franchise → tout en HT", () => {
    expect(recetteParts(12_000, 2000, "BIEN")).toEqual([{ category: "TLB1", vatBp: 2000, htCents: 10_000, vatCents: 2_000 }]);
    expect(recetteParts(12_000, null, "SERVICE")).toEqual([{ category: "TPS1", vatBp: 0, htCents: 12_000, vatCents: 0 }]);
    expect(recetteParts(-12_000, 2000, "BIEN")).toEqual([{ category: "TLB1", vatBp: 2000, htCents: -10_000, vatCents: -2_000 }]);
  });
});

describe("totaux par jour", () => {
  it("deux factures du même jour → un seul total ; avoir négatif à sa date ; jour à zéro retiré", () => {
    const body = dailyTransactions([
      { day: "2027-09-01", category: "TPS1", vatBp: 1000, htCents: 50_000, vatCents: 5_000 },
      { day: "2027-09-01", category: "TPS1", vatBp: 1000, htCents: 10_000, vatCents: 1_000 },
      { day: "2027-09-01", category: "TLB1", vatBp: 2000, htCents: 30_000, vatCents: 6_000 },
      { day: "2027-09-03", category: "TPS1", vatBp: 1000, htCents: -10_000, vatCents: -1_000 },
      { day: "2027-09-04", category: "TPS1", vatBp: 1000, htCents: 5_000, vatCents: 500 },
      { day: "2027-09-04", category: "TPS1", vatBp: 1000, htCents: -5_000, vatCents: -500 },
    ]);
    expect(body).toEqual([
      {
        date: "2027-09-01",
        category_code: "TLB1",
        currency: "EUR",
        role_code: "SE",
        tax_exclusive_amount: "300.00",
        tax_total: "60.00",
        tax_subtotals: [{ tax_percent: "20.00", taxable_amount: "300.00", tax_total: "60.00" }],
      },
      {
        date: "2027-09-01",
        category_code: "TPS1",
        currency: "EUR",
        role_code: "SE",
        tax_exclusive_amount: "600.00",
        tax_total: "60.00",
        tax_subtotals: [{ tax_percent: "10.00", taxable_amount: "600.00", tax_total: "60.00" }],
      },
      {
        date: "2027-09-03",
        category_code: "TPS1",
        currency: "EUR",
        role_code: "SE",
        tax_exclusive_amount: "-100.00",
        tax_total: "-10.00",
        tax_subtotals: [{ tax_percent: "10.00", taxable_amount: "-100.00", tax_total: "-10.00" }],
      },
    ]);
  });
  it("franchise : taux 0", () => {
    const body = dailyTransactions([{ day: "2027-09-01", category: "TPS1", vatBp: 0, htCents: 12_000, vatCents: 0 }]);
    expect(body[0]!.tax_subtotals).toEqual([{ tax_percent: "0.00", taxable_amount: "120.00", tax_total: "0.00" }]);
  });
  it("encaissements par jour et par taux ; jour à zéro retiré", () => {
    expect(
      dailyPayments([
        { day: "2027-09-02", vatBp: 1000, amountCents: 30_220 },
        { day: "2027-09-02", vatBp: 1000, amountCents: 1_000 },
        { day: "2027-09-05", vatBp: 1000, amountCents: 1_000 },
        { day: "2027-09-05", vatBp: 1000, amountCents: -1_000 },
      ]),
    ).toEqual([{ date: "2027-09-02", subtotals: [{ tax_percent: "10.00", amount: "312.20", currency_code: "EUR" }] }]);
  });
});

describe("régime de TVA envoyé", () => {
  it("franchise, mensuel, trimestriel, manquant", async () => {
    const { vatRegimeFor } = await import("./reporting.js");
    expect(vatRegimeFor({ chargesVat: false, vatPeriod: null })).toBe("vat_exemption");
    expect(vatRegimeFor({ chargesVat: true, vatPeriod: "MENSUELLE" })).toBe("monthly");
    expect(vatRegimeFor({ chargesVat: true, vatPeriod: "TRIMESTRIELLE" })).toBe("quarterly");
    expect(vatRegimeFor({ chargesVat: true, vatPeriod: null })).toBeNull();
  });
});

describe("heure de la nuit", () => {
  it("01:xx dans le fuseau du territoire", async () => {
    const { isReportHour } = await import("./reporting.js");
    expect(isReportHour(new Date("2027-09-10T23:30:00Z"), "FR_METRO")).toBe(true);
    expect(isReportHour(new Date("2027-09-10T22:59:00Z"), "FR_METRO")).toBe(false);
    expect(isReportHour(new Date("2027-09-10T21:30:00Z"), "REUNION")).toBe(true);
    expect(isReportHour(new Date("2027-09-10T23:30:00Z"), "REUNION")).toBe(false);
    expect(isReportHour(new Date("2027-01-10T00:15:00Z"), "FR_METRO")).toBe(true);
  });
});

describe("reportingPeriods : périodes affichées et fenêtres d'envoi", () => {
  it("franchise : bimestres civils, fenêtre du 25 à la fin du mois suivant, du plus récent au plus ancien", () => {
    expect(reportingPeriods("vat_exemption", "2027-09-01", "2027-12-14")).toEqual([
      { start: "2027-11-01", end: "2027-12-31", sendWindow: { from: "2028-01-25", to: "2028-01-31" } },
      { start: "2027-09-01", end: "2027-10-31", sendWindow: { from: "2027-11-25", to: "2027-11-30" } },
    ]);
    // Plancher au milieu d'un bimestre : la période commence au plancher. Février bissextile.
    expect(reportingPeriods("vat_exemption", "2027-12-10", "2028-01-03")).toEqual([
      { start: "2028-01-01", end: "2028-02-29", sendWindow: { from: "2028-03-25", to: "2028-03-31" } },
      { start: "2027-12-10", end: "2027-12-31", sendWindow: { from: "2028-01-25", to: "2028-01-31" } },
    ]);
    expect(reportingPeriods("vat_exemption", "2028-01-01", "2028-01-01")[0]?.sendWindow).toEqual({ from: "2028-03-25", to: "2028-03-31" });
  });

  it("trimestriel et mensuel : mois, fenêtre jusqu'au 10 du mois suivant", () => {
    expect(reportingPeriods("quarterly", "2027-09-01", "2027-10-05")).toEqual([
      { start: "2027-10-01", end: "2027-10-31", sendWindow: { from: "2027-11-01", to: "2027-11-10" } },
      { start: "2027-09-01", end: "2027-09-30", sendWindow: { from: "2027-10-01", to: "2027-10-10" } },
    ]);
    expect(reportingPeriods("monthly", "2027-12-01", "2027-12-31")).toEqual([{ start: "2027-12-01", end: "2027-12-31", sendWindow: { from: "2028-01-01", to: "2028-01-10" } }]);
  });

  it("aucune période avant le plancher", () => {
    expect(reportingPeriods("monthly", "2027-09-01", "2027-08-31")).toEqual([]);
  });
});
