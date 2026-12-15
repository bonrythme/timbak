import { describe, expect, it } from "vitest";
import { computeAnalytics, periodTotals } from "./compute.js";
import type { AnalyticsFacts } from "./facts.js";
import { activityInsightsSchema, checkInsightNumbers, formatPercentBp, insightsInput } from "./insights.js";
import { parsePeriod, sameMonthLastYear } from "./period.js";

const DEC = parsePeriod("2026-12-01", "2026-12-31")!;
const base: AnalyticsFacts = {
  docs: [
    { id: "a", number: "F-1", kind: "FACTURE", creditedKind: null, issuedOn: "2026-12-05", totalHtCents: 482_000, totalVatCents: 0, totalTtcCents: 482_000, clientKey: "c1", clientName: "Garage Rivière", isBalance: false },
    { id: "b", number: "F-2", kind: "FACTURE", creditedKind: null, issuedOn: "2026-11-05", totalHtCents: 430_000, totalVatCents: 0, totalTtcCents: 430_000, clientKey: "c2", clientName: "Mme Payet", isBalance: false },
  ],
  lines: [],
  movements: [],
  ledgerInvoices: new Map(),
  quotes: [],
  paid: [{ issuedOn: "2026-12-01", lastPaidOn: "2026-12-19" }],
};
const profile = { isMicro: true, chargesVat: false, territory: "REUNION" as const, legalFormCode: "1000", nafCode: "43.22A" };
const make = (f = base) => {
  const figures = computeAnalytics(f, DEC, "2027-01-10");
  return insightsInput({ figures, previous: periodTotals(f, parsePeriod("2026-11-01", "2026-11-30")!), lastYear: periodTotals(f, sameMonthLastYear(DEC)), profile });
};
const one = (observation: string, title = "Vos ventes") => ({ insights: [{ title, observation, severity: "ok" as const }] });

describe("constats de l'assistant : format", () => {
  it("au plus 3 constats, textes bornés, rien d'autre", () => {
    const c = { title: "Tout va bien", observation: "Vos ventes sont stables.", severity: "ok" };
    expect(activityInsightsSchema.safeParse({ insights: [c, c, c] }).success).toBe(true);
    expect(activityInsightsSchema.safeParse({ insights: [c, c, c, c] }).success).toBe(false);
    expect(activityInsightsSchema.safeParse({ insights: [] }).success).toBe(false);
    expect(activityInsightsSchema.safeParse({ insights: [{ ...c, title: "x".repeat(81) }] }).success).toBe(false);
    expect(activityInsightsSchema.safeParse({ insights: [{ ...c, observation: "x".repeat(301) }] }).success).toBe(false);
    expect(activityInsightsSchema.safeParse({ insights: [{ ...c, suggestedAction: "x".repeat(161) }] }).success).toBe(false);
    expect(activityInsightsSchema.safeParse({ insights: [{ ...c, severity: "rouge" }] }).success).toBe(false);
    expect(activityInsightsSchema.safeParse({ insights: [{ ...c, extra: 1 }] }).success).toBe(false);
  });

  it("pourcentages affichés à l'entier le plus proche", () => {
    expect(formatPercentBp(6_400)).toBe("64 %");
    expect(formatPercentBp(6_667)).toBe("67 %");
    expect(formatPercentBp(-1_234)).toBe("-12 %");
  });
});

describe("entrée envoyée à l'assistant", () => {
  it("valeurs déjà formatées ; aucun nom de client ; empreinte stable", () => {
    const i = make();
    const text = JSON.stringify(i.json);
    expect(text).toContain("4 820,00 €");
    expect(text).toContain("1er client");
    expect(text).not.toMatch(/Garage|Payet/);
    expect(i.sha256Input).toBe(make().sha256Input);
    const more = { ...base, movements: [{ id: "m", source: "PAIEMENT" as const, date: "2026-12-19", amountCents: 10_000, method: "VIREMENT" as const, invoiceId: "a", nature: null, clientLabel: null, reference: null }] };
    expect(make(more).sha256Input).not.toBe(i.sha256Input);
  });

  it("un prix d'achat changé sur un mois ancien ne change pas l'empreinte", () => {
    const withLine = (price: number): AnalyticsFacts => ({
      ...base,
      lines: [{ docId: "b", catalogItemId: "r", itemLabel: "Radiateur", itemUnit: "PIECE", label: "Radiateur", nature: "BIEN", unit: "PIECE", qtyMilli: 1_000, lineTotalCents: 430_000, purchasePriceHtCents: null, costFrozen: false, currentPurchaseCents: price }],
    });
    expect(make(withLine(100)).sha256Input).toBe(make(withLine(900)).sha256Input);
  });
});

describe("garde « zéro calcul » sur les nombres écrits", () => {
  const input = make();
  it("montants présents, formats tolérés", () => {
    expect(checkInsightNumbers(one("Vous avez vendu 4 820,00 € ce mois-ci."), input)).toBe("OK");
    expect(checkInsightNumbers(one("Vous avez vendu 4 820,00 €."), input)).toBe("OK");
    expect(checkInsightNumbers(one("Vous avez vendu 4 820 €."), input)).toBe("OK");
    expect(checkInsightNumbers(one("Vous avez vendu 4 820,00€."), input)).toBe("OK");
    expect(checkInsightNumbers(one("Vous avez vendu 4 900 €."), input)).toBe("NOMBRE_INCONNU");
    expect(checkInsightNumbers(one("Vous avez vendu 4 820,50 €."), input)).toBe("NOMBRE_INCONNU");
  });
  it("pourcentages et jours", () => {
    expect(checkInsightNumbers(one("Vos ventes progressent de 12 %."), input)).toBe("OK");
    expect(checkInsightNumbers(one("Vos ventes progressent de 12%."), input)).toBe("OK");
    expect(checkInsightNumbers(one("Vos ventes progressent de 13 %."), input)).toBe("NOMBRE_INCONNU");
    expect(checkInsightNumbers(one("Payé en 18 jours en moyenne."), input)).toBe("OK");
    expect(checkInsightNumbers(one("Payé en 20 jours en moyenne."), input)).toBe("NOMBRE_INCONNU");
  });
  it("petits entiers, rangs, années, dates permis ; autres nombres refusés", () => {
    expect(checkInsightNumbers(one("Vos 3 clients sur 12 mois, en 2026 : le 1er client du 1er au 14 décembre."), input)).toBe("OK");
    expect(checkInsightNumbers(one("Il vous faut 45 nouveaux clients."), input)).toBe("NOMBRE_INCONNU");
    expect(checkInsightNumbers({ insights: [{ title: "Ventes", observation: "Stables.", severity: "ok", suggestedAction: "Relancez 40 devis." }] }, input)).toBe("NOMBRE_INCONNU");
  });
  it("nom d'article envoyé contenant des chiffres : permis (revue T2.6, I1)", () => {
    const withItem = make({ ...base, lines: [{ docId: "a", catalogItemId: "r", itemLabel: "Radiateur 1500 W", itemUnit: "PIECE", label: "Radiateur 1500 W", nature: "BIEN", unit: "PIECE", qtyMilli: 1_000, lineTotalCents: 482_000, purchasePriceHtCents: null, costFrozen: false, currentPurchaseCents: null }] });
    expect(checkInsightNumbers(one("Votre Radiateur 1500 W fait 4 820,00 € de ventes."), withItem)).toBe("OK");
    expect(checkInsightNumbers(one("Votre radiateur 1500 w se vend bien."), withItem)).toBe("OK");
    expect(checkInsightNumbers(one("Un Radiateur 1600 W se vendrait mieux."), withItem)).toBe("NOMBRE_INCONNU");
  });
  it("contournements refusés : échelle, mois collé, année absente, signe inversé (revue T2.6, I2)", () => {
    expect(checkInsightNumbers(one("Environ 5 k€ de ventes."), input)).toBe("NOMBRE_INCONNU");
    expect(checkInsightNumbers(one("Près de 12 mille euros."), input)).toBe("NOMBRE_INCONNU");
    expect(checkInsightNumbers(one("Une hausse de 10 pour cent."), input)).toBe("NOMBRE_INCONNU");
    expect(checkInsightNumbers(one("Ventes 3 fois plus fortes."), input)).toBe("NOMBRE_INCONNU");
    expect(checkInsightNumbers(one("Prenez 25 décisions."), input)).toBe("NOMBRE_INCONNU");
    expect(checkInsightNumbers(one("Environ 2050 de ventes."), input)).toBe("NOMBRE_INCONNU");
    expect(checkInsightNumbers(one("Vos ventes : -12 %."), input)).toBe("NOMBRE_INCONNU");
    expect(checkInsightNumbers(one("Vos ventes : +12 %."), input)).toBe("OK");
    expect(checkInsightNumbers(one("Le 25 décembre 2026."), input)).toBe("OK");
  });
  it("mots interdits", () => {
    expect(checkInsightNumbers(one("Vos bilans sont bons."), input)).toBe("MOT_INTERDIT");
    expect(checkInsightNumbers(one("Votre bilan est bon."), input)).toBe("MOT_INTERDIT");
    expect(checkInsightNumbers(one("Votre EBE progresse."), input)).toBe("MOT_INTERDIT");
    expect(checkInsightNumbers(one("Un bon ratio."), input)).toBe("MOT_INTERDIT");
  });
});
