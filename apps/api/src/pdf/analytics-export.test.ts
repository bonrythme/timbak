import { computeAnalytics, INSIGHTS_FORBIDDEN, parsePeriod, type AnalyticsFacts, type ExpenseRow } from "@timbak/shared";
import { describe, expect, it } from "vitest";
import { analyticsCsv, analyticsPdf, expensesCsv, type AnalyticsExport } from "./analytics-export.js";
import { pdfTexts } from "./pdf-text.test-helper.js";

const DEC = parsePeriod("2026-12-01", "2026-12-31")!;
const facts: AnalyticsFacts = {
  docs: [
    { id: "a", number: "F-2026-0001", kind: "FACTURE", creditedKind: null, issuedOn: "2026-12-05", totalHtCents: 100_000, totalVatCents: 20_000, totalTtcCents: 120_000, clientKey: "c1", clientName: "=Garage; Rivière", isBalance: false },
    { id: "b", number: "A-2026-0001", kind: "AVOIR", creditedKind: "FACTURE", issuedOn: "2026-12-08", totalHtCents: 10_000, totalVatCents: 2_000, totalTtcCents: 12_000, clientKey: "c1", clientName: "Garage Rivière", isBalance: false },
  ],
  lines: [
    { docId: "a", catalogItemId: "r", itemLabel: "Radiateur", itemUnit: "PIECE", label: "Radiateur", nature: "BIEN", unit: "PIECE", qtyMilli: 2_000, lineTotalCents: 60_000, purchasePriceHtCents: 12_345, costFrozen: true, currentPurchaseCents: 12_345 },
    { docId: "a", catalogItemId: null, itemLabel: null, itemUnit: null, label: "Pose", nature: "SERVICE", unit: "HEURE", qtyMilli: 1_000, lineTotalCents: 40_000, purchasePriceHtCents: null, costFrozen: true, currentPurchaseCents: null },
  ],
  movements: [],
  ledgerInvoices: new Map(),
  quotes: [],
  paid: [],
};
const exp = (f = facts): AnalyticsExport => ({
  company: { legalName: "PLOMBERIE DU LAGON", siret: "73282932000074" },
  figures: computeAnalytics(f, DEC, "2027-01-10"),
  docs: f.docs,
  chargesVat: true,
});
const forbidden = (t: string) => INSIGHTS_FORBIDDEN.filter((w) => new RegExp(`(^|[^\\p{L}])${w}([^\\p{L}]|$)`, "iu").test(t.replace("ni un bilan comptable, ni un conseil fiscal", "")));

describe("export de l'analyse", () => {
  it("tableur : sections, pièces de la période, sans prix d'achat unitaire ni formule", () => {
    const csv = analyticsCsv(exp());
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv).toContain("Analyse d'activité;Décembre 2026");
    expect(csv).toContain("Ventes HT;900,00");
    expect(csv).toContain("F-2026-0001;05/12/2026;'=Garage Rivière;Facture;1000,00;200,00;1200,00");
    expect(csv).toContain("A-2026-0001;08/12/2026;Garage Rivière;Avoir;-100,00;-20,00;-120,00");
    expect(csv).toContain("Radiateur;Bien;600,00;353,10;");
    expect(csv).toContain("Lignes sans article du catalogue;Prestation;400,00;;prix d'achat non renseigné");
    expect(csv).not.toContain("123,45");
    expect(csv).toContain("Ce n'est ni un bilan comptable, ni un conseil fiscal.");
    expect(forbidden(csv)).toEqual([]);
  });

  it("PDF : valide, mêmes contenus", async () => {
    const pdf = await analyticsPdf(exp(), new Date("2027-01-10T08:00:00Z"));
    expect(Buffer.from(pdf).subarray(0, 4).toString()).toBe("%PDF");
    const text = pdfTexts(pdf).join(" ");
    expect(text).toContain("Analyse d'activité — Décembre 2026");
    expect(text).toContain("F-2026-0001");
    expect(text).toContain("prix d'achat non renseigné");
    expect(text).not.toContain("123,45");
    expect(forbidden(text)).toEqual([]);
  });

  it("période vide : fichiers valides", async () => {
    const empty = { ...facts, docs: [], lines: [] };
    expect(analyticsCsv(exp(empty))).toContain("Aucune pièce sur cette période.");
    expect(Buffer.from(await analyticsPdf(exp(empty), new Date())).subarray(0, 4).toString()).toBe("%PDF");
  });

  it("frais : section seulement si l'entreprise a une source ; avoir fournisseur négatif, reste à classer en clair", async () => {
    const r = (key: string, category: ExpenseRow["category"], cents: number, o: Partial<ExpenseRow> = {}): ExpenseRow => ({
      key, source: "RECUE", id: key, on: "2026-12-10", supplier: "Point P", label: "Facture", number: "F-1", ttcCents: cents, isCreditNote: cents < 0, receivedState: "A_REGARDER",
      status: "CLASSE", autoReason: null, category, notReason: null, vat: { mode: "FACTURE", rateBp: null, cents: null }, countedCents: cents, vatUnknown: false, needsAmounts: false, linkedBankLineId: null,
      linkProposal: null, suggestion: null, ...o,
    });
    const withExpenses = { ...facts, expenses: [r("a", "MATERIAUX", -24_000), r("b", null, 61_240, { status: "A_CLASSER", countedCents: null })], expenseSources: true };
    const text = pdfTexts(await analyticsPdf(exp(withExpenses), new Date())).join(" ");
    expect(text).toContain("Vos frais par catégorie");
    expect(text).toContain("Matériaux et marchandises");
    expect(text).toContain("Après achats et sous-traitance");
    expect(text).toContain("612,40 € de frais pas encore classés (1)");
    expect(forbidden(text)).toEqual([]);
    expect(pdfTexts(await analyticsPdf(exp(), new Date())).join(" ")).not.toContain("Vos frais par catégorie");

    const csv = expensesCsv({ company: { legalName: "PLOMBERIE DU LAGON", siret: null }, period: DEC, rows: [r("a", "MATERIAUX", -24_000, { countedCents: -20_000 })], chargesVat: true });
    expect(csv).toContain("10/12/2026;Point P;Facture;Matériaux et marchandises;-200,00;-40,00;-240,00;Facture reçue;F-1;");
    expect(expensesCsv({ company: { legalName: "X", siret: null }, period: DEC, rows: [], chargesVat: false })).toContain("Aucun frais classé sur cette période.");
    expect(forbidden(csv)).toEqual([]);
  });
});
