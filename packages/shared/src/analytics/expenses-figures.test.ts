import { describe, expect, it } from "vitest";
import type { ExpenseRow } from "../expenses/register.js";
import { computeAnalytics } from "./compute.js";
import { activityFiguresDtoSchema } from "./dto.js";
import type { AnalyticsFacts } from "./facts.js";
import { checkInsightNumbers, insightsInput } from "./insights.js";
import { parsePeriod } from "./period.js";

/* T2.6 étape 2 (ADR-037) — frais dans l'analyse : deux totaux « Après… », par catégorie, variation, mois par mois. */

const DEC = parsePeriod("2026-12-01", "2026-12-31")!;
const Q4 = parsePeriod("2026-10-01", "2026-12-31")!;
let n = 0;
const row = (on: string, category: ExpenseRow["category"], cents: number, o: Partial<ExpenseRow> = {}): ExpenseRow => ({
  key: `BANQUE:${n}`, source: "BANQUE", id: String(n++), on, supplier: null, label: "X", number: null, ttcCents: cents, isCreditNote: false, receivedState: null,
  status: "CLASSE", autoReason: null, category, notReason: null, vat: null, countedCents: cents, vatUnknown: false, needsAmounts: false, linkedBankLineId: null,
  linkProposal: null, suggestion: null, ...o,
});
const facts = (expenses: ExpenseRow[]): AnalyticsFacts => ({
  docs: [{ id: "a", number: "F-1", kind: "FACTURE", creditedKind: null, issuedOn: "2026-12-05", totalHtCents: 482_000, totalVatCents: 0, totalTtcCents: 482_000, clientKey: "c", clientName: "X", isBalance: false }],
  lines: [], movements: [], ledgerInvoices: new Map(), quotes: [], paid: [], expenses, expenseSources: true,
});
const months3 = (cat: ExpenseRow["category"], cents: number) => ["2026-09-10", "2026-10-10", "2026-11-10"].map((d) => row(d, cat, cents));
const profile = { isMicro: false, chargesVat: true, territory: "FR_METRO" as const, legalFormCode: null, nafCode: null };
const one = (observation: string) => ({ insights: [{ title: "Vos frais", observation, severity: "ok" as const }] });

describe("frais dans l'analyse", () => {
  it("après achats et sous-traitance, après tous vos frais ; pas un frais et à classer hors totaux", () => {
    const f = computeAnalytics(
      facts([
        row("2026-12-03", "MATERIAUX", 100_000), row("2026-12-04", "SOUS_TRAITANCE", 21_000), row("2026-12-05", "VEHICULE", 98_000),
        row("2026-12-06", null, 0, { status: "A_CLASSER", countedCents: null, ttcCents: 61_240 }), row("2026-12-07", "PAS_UN_FRAIS", 0, { status: "PAS_UN_FRAIS", countedCents: null }),
        row("2026-12-08", "VEHICULE", 6_240, { vatUnknown: true }),
      ]),
      DEC,
      "2027-01-10",
    );
    expect(f.expenses).toMatchObject({ directCents: 121_000, totalCents: 225_240, afterDirectCents: 361_000, afterAllCents: 256_760, toClassify: { count: 1, cents: 61_240 }, vatUnknownCents: 6_240, hasSources: true });
    expect(f.expenses.byCategory.map((c) => c.category)).toEqual(["MATERIAUX", "SOUS_TRAITANCE", "VEHICULE"]);
    expect(activityFiguresDtoSchema.parse(f)).toBeTruthy();
  });

  it("total négatif permis", () => {
    const f = computeAnalytics(facts([row("2026-12-03", "MATERIAUX", 500_000)]), DEC, "2027-01-10");
    expect(f.expenses.afterAllCents).toBe(-18_000);
  });

  it("variation : mois fini contre la moyenne des 3 mois finis d'avant, « en hausse » au-delà de +30 %", () => {
    const f = computeAnalytics(facts([...months3("MATERIAUX", 100_000), row("2026-12-03", "MATERIAUX", 135_000), ...months3("VEHICULE", 10_000), row("2026-12-03", "VEHICULE", 9_000)]), DEC, "2027-01-10");
    expect(f.expenses.byCategory.find((c) => c.category === "MATERIAUX")).toEqual({ category: "MATERIAUX", cents: 135_000, changeBp: 3_500, rising: true });
    expect(f.expenses.byCategory.find((c) => c.category === "VEHICULE")).toEqual({ category: "VEHICULE", cents: 9_000, changeBp: -1_000, rising: false });
  });

  it("pas de variation : mois en cours, un des 3 mois à compléter ou vide, moyenne sous 50 €", () => {
    const base = [...months3("MATERIAUX", 100_000), row("2026-12-03", "MATERIAUX", 135_000)];
    expect(computeAnalytics(facts(base), DEC, "2026-12-15").expenses.byCategory[0]!.changeBp).toBeNull();
    const incomplete = [...base, row("2026-10-20", null, 0, { status: "A_CLASSER", countedCents: null })];
    expect(computeAnalytics(facts(incomplete), DEC, "2027-01-10").expenses.byCategory[0]!.changeBp).toBeNull();
    const hole = [row("2026-09-10", "MATERIAUX", 100_000), row("2026-11-10", "MATERIAUX", 100_000), row("2026-12-03", "MATERIAUX", 135_000)];
    expect(computeAnalytics(facts(hole), DEC, "2027-01-10").expenses.byCategory[0]!.changeBp).toBeNull();
    const small = [...months3("BANQUE", 4_900), row("2026-12-03", "BANQUE", 9_000)];
    expect(computeAnalytics(facts(small), DEC, "2027-01-10").expenses.byCategory[0]!.changeBp).toBeNull();
  });

  it("trimestre fini comparé au trimestre d'avant ; mois par mois avec frais et « à compléter »", () => {
    const f = computeAnalytics(facts([row("2026-08-10", "MATERIAUX", 100_000), row("2026-11-10", "MATERIAUX", 120_000), row("2026-12-10", null, 0, { status: "A_CLASSER", countedCents: null })]), Q4, "2027-01-10");
    expect(f.expenses.byCategory[0]!.changeBp).toBeNull(); // trimestre avec un frais à classer
    const g = computeAnalytics(facts([row("2026-08-10", "MATERIAUX", 100_000), row("2026-11-10", "MATERIAUX", 120_000)]), Q4, "2027-01-10");
    expect(g.expenses.byCategory[0]!.changeBp).toBe(2_000);
    const dec = f.months.at(-1)!;
    expect(dec).toMatchObject({ expensesCents: 0, afterAllCents: 482_000, incomplete: true });
    expect(f.months.at(-2)).toMatchObject({ expensesCents: 120_000, incomplete: false });
  });

  it("sans aucune source de frais : rien à classer, pas de source", () => {
    const f = computeAnalytics({ ...facts([]), expenseSources: false }, DEC, "2027-01-10");
    expect(f.expenses).toMatchObject({ hasSources: false, totalCents: 0, afterAllCents: 482_000 });
  });
});

describe("frais envoyés à l'assistant et garde des nombres", () => {
  const input = () => {
    const figures = computeAnalytics(facts([row("2026-12-03", "MATERIAUX", 500_000), row("2026-12-06", null, 0, { status: "A_CLASSER", countedCents: null, ttcCents: 61_240 })]), DEC, "2027-01-10");
    return insightsInput({ figures, previous: { soldHtCents: 0, cashedTtcCents: 0 }, lastYear: { soldHtCents: 0, cashedTtcCents: 0 }, profile });
  };
  it("valeurs formatées, signe gardé, reste à classer", () => {
    const t = JSON.stringify(input().json);
    expect(t).toContain("Matériaux et marchandises");
    expect(t).toContain("-180,00 €");
    expect(t).toContain("612,40 €");
  });
  it("montant négatif écrit avec - ou − accepté s'il est négatif ; signe refusé sur une valeur positive ; montant inventé refusé", () => {
    const i = input();
    expect(checkInsightNumbers(one("Après tous vos frais : −180,00 €."), i)).toBe("OK");
    expect(checkInsightNumbers(one("Après tous vos frais : -180 €."), i)).toBe("OK");
    expect(checkInsightNumbers(one("Il vous reste 180,00 € à trouver."), i)).toBe("OK");
    expect(checkInsightNumbers(one("Vos achats : −5 000,00 €."), i)).toBe("NOMBRE_INCONNU");
    expect(checkInsightNumbers(one("Vos achats : 5 000,00 €."), i)).toBe("OK");
    expect(checkInsightNumbers(one("Il reste 1 frais à classer (612,40 €)."), i)).toBe("OK");
    expect(checkInsightNumbers(one("Après tous vos frais : 2 630,00 €."), i)).toBe("NOMBRE_INCONNU");
  });
  it("l'empreinte change quand un frais change", () => {
    const a = input().sha256Input;
    const figures = computeAnalytics(facts([row("2026-12-03", "MATERIAUX", 500_100)]), DEC, "2027-01-10");
    const b = insightsInput({ figures, previous: { soldHtCents: 0, cashedTtcCents: 0 }, lastYear: { soldHtCents: 0, cashedTtcCents: 0 }, profile }).sha256Input;
    expect(a).not.toBe(b);
  });
});
